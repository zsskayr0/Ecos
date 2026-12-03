import { preferenciasAplicativoApi } from "./api";
import { lerVisualizacoes, visualizacoesDaConta, type VisualizacaoPersonalizada } from "./visualizacoes";
import { CHAVE_PREFERENCIAS_APLICATIVO, PADRAO_PREFERENCIAS_APLICATIVO, lerPreferenciasAplicativo, salvarPreferenciasAplicativo, type PreferenciasAplicativo } from "./preferencias-aplicativo";

/**
 * Preferências do aplicativo por conta: o servidor guarda o documento e cada aparelho espelha uma cópia no
 * `localStorage` (que continua sendo o que o app lê, então tudo funciona offline). Ao entrar sobe o que o aparelho já
 * tinha se a conta nunca salvou; depois cada mudança vai ao servidor (com atraso curto) e os outros aparelhos a puxam
 * ao voltar o foco e de tempos em tempos. As visualizações são mescladas por ID.
 */
const CHAVE_DONO = "ecos:preferencias-aplicativo:usuario";
/** Só fazem sentido no aparelho em que foram escolhidas: ficam fora do que sincroniza. */
export const CHAVES_SO_DO_APARELHO = ["aceleracaoHardware", "escalaInterface"] as const satisfies readonly (keyof PreferenciasAplicativo)[];
const ATRASO_ENVIO_MS = 800;
const INTERVALO_PUXAR_MS = 5 * 60_000;

function paraOServidor(p: PreferenciasAplicativo): Record<string, unknown> {
  const doc: Record<string, unknown> = { ...p };
  doc.visualizacoes = visualizacoesDaConta(p);
  doc.visualizacoesIniciadas = true;
  for (const c of CHAVES_SO_DO_APARELHO) delete doc[c];
  return doc;
}

function preferenciaDoServidor(dados: Record<string, unknown>) {
  const local = lerPreferenciasAplicativo();
  const conhecidas = Object.fromEntries(Object.entries(dados).filter(([k]) => k in PADRAO_PREFERENCIAS_APLICATIVO && !(CHAVES_SO_DO_APARELHO as readonly string[]).includes(k)));
  const nova = { ...PADRAO_PREFERENCIAS_APLICATIVO, ...conhecidas } as PreferenciasAplicativo;
  for (const c of CHAVES_SO_DO_APARELHO) (nova as unknown as Record<string, unknown>)[c] = local[c];
  return nova;
}

/** Sincroniza as definições por ID, incluindo exclusões na fila offline da conta. */
export function iniciarSincroniaPreferenciasAplicativo(usuarioId: string): () => void {
  type Mudancas = Record<string, VisualizacaoPersonalizada | null>;
  const chaveFila = `ecos:visualizacoes-pendentes:${usuarioId}`;
  let mudancas: Mudancas = Object.create(null);
  try { Object.assign(mudancas, JSON.parse(localStorage.getItem(chaveFila) ?? "{}")); } catch { /* sem armazenamento */ }
  let ativo = true;
  let aplicando = false;
  let enviando = false;
  let pendente = Object.keys(mudancas).length > 0;
  let versao = 0;
  let timer: number | undefined;
  let outroDono = false;
  try {
    const dono = localStorage.getItem(CHAVE_DONO);
    outroDono = dono !== null && dono !== usuarioId;
  } catch { /* sem armazenamento */ }
  if (outroDono) salvarPreferenciasAplicativo(preferenciaDoServidor({}));
  let precisaCarregarConta = outroDono;
  let anteriores = visualizacoesDaConta(lerPreferenciasAplicativo());
  try { localStorage.setItem(CHAVE_DONO, usuarioId); } catch { /* sem armazenamento */ }

  function guardarFila() {
    try { localStorage.setItem(chaveFila, JSON.stringify(mudancas)); } catch { /* sem armazenamento */ }
  }
  function conciliar(remotas: unknown) {
    const mapa = new Map(lerVisualizacoes(remotas).map((v) => [v.id, v]));
    for (const [id, valor] of Object.entries(mudancas)) {
      if (valor) mapa.set(id, valor);
      else mapa.delete(id);
    }
    return [...mapa.values()];
  }
  function aplicar(nova: PreferenciasAplicativo) {
    anteriores = visualizacoesDaConta(nova);
    if (JSON.stringify(nova) === JSON.stringify(lerPreferenciasAplicativo())) return;
    aplicando = true;
    try { salvarPreferenciasAplicativo(nova); } finally { aplicando = false; }
  }
  async function sincronizar() {
    if (!ativo || enviando) return;
    enviando = true;
    const revisao = versao;
    const alteracoes = { ...mudancas };
    try {
      if (precisaCarregarConta) {
        const remoto = await preferenciasAplicativoApi.obter();
        if (!ativo || versao !== revisao) return;
        precisaCarregarConta = false;
        aplicar({ ...preferenciaDoServidor(remoto.dados), visualizacoes: conciliar(remoto.dados.visualizacoes) });
        if (remoto.dados.visualizacoesIniciadas !== true) pendente = true;
        if (pendente) agendar();
        return;
      }
      if (pendente) {
        const remoto = await preferenciasAplicativoApi.salvar(paraOServidor(lerPreferenciasAplicativo()), alteracoes);
        if (!ativo) return;
        for (const [id, valor] of Object.entries(alteracoes)) {
          if (mudancas[id] === valor) delete mudancas[id];
        }
        guardarFila();
        pendente = versao !== revisao;
        aplicar({
          ...lerPreferenciasAplicativo(),
          visualizacoesIniciadas: remoto.dados.visualizacoesIniciadas === true,
          visualizacoes: conciliar(remoto.dados.visualizacoes),
        });
      } else {
        const remoto = await preferenciasAplicativoApi.obter();
        if (!ativo || versao !== revisao) return;
        if (remoto.definido) {
          aplicar(preferenciaDoServidor(remoto.dados));
          if (remoto.dados.visualizacoesIniciadas !== true) pendente = true;
        }
        else if (!outroDono) pendente = true;
      }
    } catch {
      return; // Reagendado quando recuperar a rede ou o foco.
    } finally {
      enviando = false;
      if (ativo && versao !== revisao && pendente) agendar();
    }
    if (pendente) agendar();
  }
  function agendar() {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { void sincronizar(); }, ATRASO_ENVIO_MS);
  }
  const aoSalvar = () => {
    if (aplicando) return;
    const novas = visualizacoesDaConta(lerPreferenciasAplicativo());
    const porId = new Map(anteriores.map((v) => [v.id, v]));
    for (const vista of novas) {
      if (JSON.stringify(porId.get(vista.id)) !== JSON.stringify(vista)) mudancas[vista.id] = vista;
      porId.delete(vista.id);
    }
    for (const id of porId.keys()) mudancas[id] = null;
    guardarFila();
    anteriores = novas;
    versao++;
    pendente = true;
    agendar();
  };
  const aoVoltar = () => { if (document.visibilityState === "visible") void sincronizar(); };
  const relogio = window.setInterval(aoVoltar, INTERVALO_PUXAR_MS);
  window.addEventListener("ecos:preferencias-aplicativo", aoSalvar);
  document.addEventListener("visibilitychange", aoVoltar);
  window.addEventListener("focus", aoVoltar);
  window.addEventListener("online", aoVoltar);
  void sincronizar();
  return () => {
    ativo = false;
    window.clearTimeout(timer);
    window.clearInterval(relogio);
    window.removeEventListener("ecos:preferencias-aplicativo", aoSalvar);
    document.removeEventListener("visibilitychange", aoVoltar);
    window.removeEventListener("focus", aoVoltar);
    window.removeEventListener("online", aoVoltar);
  };
}
