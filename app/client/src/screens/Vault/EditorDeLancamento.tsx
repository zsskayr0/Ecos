import { useEffect, useRef, useState } from "react";
import { isoDoSqlite } from "@/lib/format";
import { ChevronLeft, Receipt } from "lucide-react";
import { vault, ApiError, bloqueioDeMensalidade, enviarLancamentoParaEspaco, type TransacaoApi, type FormaPagamento } from "@/lib/api";
import { SeletorDestino } from "./SeletorDestino";
import { BloqueioGlobal, BloqueioReajuste, type BloqueioPendente } from "./mensalidades/BloqueioReajuste";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { EmptyState } from "@/components/common/EmptyState";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useAppUI } from "@/lib/ui-context";
import { TransactionForm } from "@/screens/Create/TransactionForm";
import { useAutoriaDoCofre } from "@/lib/use-autoria-cofre";
import { DRAFT_VAZIO, type CapturaDraft } from "@/screens/Create/CreateFlow";
import { ComprovantesDaTransacao } from "./comprovantes/ComprovantesDaTransacao";
import { useCategoriasDeLucros } from "./fechamento/useCategoriasDeLucros";
import { useListaDeLancamentos, useResumoDaLista } from "@/lib/lista-lancamentos";
import { BarraSlide } from "./BarraSlide";
import { useConfirmar } from "@/components/common/useConfirmar";

const CHAVE_SLIDE = "ecos:cofre:modo-slide";
const lerSlide = () => { try { return localStorage.getItem(CHAVE_SLIDE) === "1"; } catch { return false; } };

/**
 * Edição de um lançamento: carrega, edita, salva e apaga (`GET`/`PATCH`/`DELETE /vault/transacoes/:id`). Usa o mesmo
 * formulário do novo lançamento, preenchido com a transação. Apagar dado financeiro continua com a cópia literal da
 * spec (seção 1.4): sem humor. Vive em dois lugares: a tela de detalhe e o painel ao lado do comprovante.
 */
export function EditorDeLancamento({ id: idDaRota, aoSalvar, aoExcluir, aoFechar, aninhado = false, comComprovantes = true }: {
  id?: string;
  aoSalvar: () => void;
  aoExcluir: () => void;
  aoFechar: () => void;
  /** Dentro de outra janela do Cofre (o painel do comprovante): não repete o contêiner de página inteira. */
  aninhado?: boolean;
  /** `false` esconde o container de anexos do formulário. */
  comComprovantes?: boolean;
}) {
  const { notificar } = useRefreshBus();
  const { abrirCaptura, espacoAtivo } = useAppUI();
  const { equipes } = useMinhasEquipes();
  const [enviando, setEnviando] = useState<{ destino: string; mover: boolean; ocupado: boolean } | null>(null);
  const destinos = [...(espacoAtivo !== "pessoal" ? [{ espaco: "pessoal", nome: "Pessoal" }] : []), ...equipes.filter((e) => `equipe:${e.id}` !== espacoAtivo).map((e) => ({ espaco: `equipe:${e.id}`, nome: e.nome }))];
  const autoria = useAutoriaDoCofre();
  const categoriasDeLucros = useCategoriasDeLucros();
  const raiz = useRef<HTMLDivElement>(null);
  const lista = useListaDeLancamentos();
  const resumo = useResumoDaLista();
  // Modo Slide: a janela fica aberta (só o X fecha) e as setas passam pelos lançamentos da lista, na ordem e com os filtros escolhidos.
  const [slide, setSlide] = useState(() => !aninhado && lerSlide());
  const [id, setId] = useState(idDaRota);
  useEffect(() => { setId(idDaRota); }, [idDaRota]);
  const [excluidos, setExcluidos] = useState<ReadonlySet<string>>(new Set());
  const [direcao, setDirecao] = useState<"next" | "prev">("next");
  const [pendente, setPendente] = useState<1 | -1 | null>(null);
  const [salvoTick, setSalvoTick] = useState(0);
  const [salvoVisivel, setSalvoVisivel] = useState(false);
  useEffect(() => {
    if (!salvoVisivel) return;
    const t = window.setTimeout(() => setSalvoVisivel(false), 2200);
    return () => window.clearTimeout(t);
  }, [salvoVisivel, salvoTick]);
  const [batida, setBatida] = useState<{ tick: number; dir: 1 | -1 } | null>(null);
  const base = useRef("");
  const [tx, setTx] = useState<TransacaoApi | null>(null);
  const [naoEncontrada, setNaoEncontrada] = useState(false);
  const [draft, setDraft] = useState<CapturaDraft>(DRAFT_VAZIO);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [bloqueio, setBloqueio] = useState<BloqueioPendente | null>(null);
  const { confirmar: perguntarAntes, dialogo: dialogoDescarte } = useConfirmar();
  // Pagador/recebedor gravado cujo nome não veio (a lista falhou ou não o trouxe): com o campo vazio, salvar mantém o vínculo.
  const beneficiarioSemNome = useRef<string | null>(null);

  useEffect(() => {
    if (!id) { setNaoEncontrada(true); return; }
    setNaoEncontrada(false);
    if (!slide) setTx(null);
    // Só a resposta do lançamento pedido por último vale: no Modo Slide, a de um anterior pode chegar depois.
    let vivo = true;
    Promise.all([vault.transacoes.obter(id), vault.beneficiarios.listar().catch(() => [])])
      .then(([t, bens]) => {
        if (!vivo) return;
        const nomeBeneficiario = bens.find((b) => b.id === t.beneficiario_id)?.nome ?? "";
        beneficiarioSemNome.current = t.beneficiario_id && !nomeBeneficiario ? t.beneficiario_id : null;
        setTx(t);
        const carregado: CapturaDraft = {
          ...DRAFT_VAZIO,
          texto: t.descricao,
          valorCentavos: t.valor_centavos,
          tipoTransacao: t.tipo,
          categoriaId: t.categoria_id,
          contaId: t.conta_id,
          formaPagamento: (t.forma_pagamento as FormaPagamento | null) ?? null,
          beneficiarioNome: nomeBeneficiario,
          statusTransacao: t.status,
          dataTransacao: t.data,
          observacoesTransacao: t.observacoes ?? "",
        };
        base.current = JSON.stringify(carregado);
        setDraft(carregado);
        setPendente(null);
      })
      .catch(() => { if (vivo) setNaoEncontrada(true); });
    return () => { vivo = false; };
  }, [id]);

  const visiveis = lista.filter((i) => !excluidos.has(i));
  const indice = id ? visiveis.indexOf(id) : -1;
  const sujo = !!tx && base.current !== "" && JSON.stringify(draft) !== base.current;
  function ir(dir: 1 | -1, forcar = false) {
    const alvo = indice >= 0 ? visiveis[indice + dir] : undefined;
    if (!alvo) { setBatida((b) => ({ tick: (b?.tick ?? 0) + 1, dir })); return; }
    if (sujo && !forcar) { setPendente(dir); return; }
    setErro(null);
    setPendente(null);
    setDirecao(dir === 1 ? "next" : "prev");
    setId(alvo);
  }
  const irRef = useRef(ir);
  irRef.current = ir;
  async function salvarEIr() { const dir = pendente; if (dir && await salvar(false)) ir(dir, true); }
  function alternarSlide() {
    setSlide((v) => { const n = !v; try { localStorage.setItem(CHAVE_SLIDE, n ? "1" : "0"); } catch { /* vale só nesta sessão */ } return n; });
    setPendente(null);
  }
  // Setas do teclado: ← → andam pela lista (dentro de um campo de texto elas movem o cursor; com Alt/Ctrl valem em qualquer lugar).
  useEffect(() => {
    if (!slide) return;
    function aoTeclar(e: KeyboardEvent) {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented) return;
      const alvo = e.target as HTMLElement | null;
      if (alvo?.closest(".cofre-calc")) return;
      const editando = !!alvo && (alvo.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(alvo.tagName));
      if (editando && !(e.altKey || e.ctrlKey || e.metaKey)) return;
      const foco = document.activeElement;
      if (foco && foco !== document.body && !raiz.current?.contains(foco)) return;
      e.preventDefault();
      irRef.current(e.key === "ArrowRight" ? 1 : -1);
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [slide]);

  /** Abre um lançamento novo já preenchido com os dados deste (sem anexos), para editar antes de salvar. */
  function duplicar() {
    if (!tx) return;
    const copia: Partial<CapturaDraft> = { ...draft, texto: `${draft.texto.trim()} (cópia)` };
    aoFechar();
    abrirCaptura("transacao", null, copia);
  }

  async function salvar(avancar = true): Promise<boolean> {
    // Enquanto o próximo lançamento carrega (Modo Slide), a tela ainda mostra o anterior: não grava um por cima do outro.
    if (!id || !tx || tx.id !== id) return false;
    setSalvando(true);
    setErro(null);
    try {
      let beneficiarioId: string | undefined = beneficiarioSemNome.current ?? undefined;
      if (draft.beneficiarioNome.trim()) {
        const b = await vault.beneficiarios.criarOuEncontrar({ nome: draft.beneficiarioNome.trim() });
        beneficiarioId = b.id;
      }
      await vault.transacoes.atualizar(id, {
        tipo: draft.tipoTransacao,
        valor_centavos: draft.valorCentavos,
        data: draft.dataTransacao,
        descricao: draft.texto.trim(),
        categoria_id: draft.categoriaId ?? undefined,
        conta_id: draft.contaId ?? undefined,
        beneficiario_id: beneficiarioId,
        forma_pagamento: draft.formaPagamento ?? undefined,
        status: draft.statusTransacao,
        observacoes: draft.observacoesTransacao.trim() || undefined,
      });
      notificar();
      if (slide) {
        base.current = JSON.stringify(draft);
        setSalvoTick((n) => n + 1);
        setSalvoVisivel(true);
        // No Modo Slide salvar já passa para o próximo da lista; no último, fica por aqui mostrando "Salvo".
        const proximo = indice >= 0 ? visiveis[indice + 1] : undefined;
        if (avancar && proximo) { setErro(null); setPendente(null); setDirecao("next"); setId(proximo); }
      } else aoSalvar();
      return true;
    } catch (e) {
      // Recebimento de mensalidade com reajuste sem decisão: o diálogo resolve o ciclo e salva de novo.
      const b = bloqueioDeMensalidade(e);
      if (b) setBloqueio({ ...b, repetir: () => salvar(avancar) });
      else setErro(e instanceof ApiError ? e.message : "Não foi possível salvar.");
      return false;
    } finally {
      setSalvando(false);
    }
  }

  /** Copia (ou move) o lançamento para o Cofre de outra equipe. Os dois Cofres precisam estar destrancados por esta pessoa. */
  async function enviar() {
    if (!tx || !enviando?.destino) return;
    const alvo = destinos.find((d) => d.espaco === enviando.destino);
    setEnviando({ ...enviando, ocupado: true });
    setErro(null);
    try {
      const r = await enviarLancamentoParaEspaco(tx, enviando.destino, { mover: enviando.mover });
      notificar();
      setEnviando(null);
      if (r.anexosFalharam > 0) { setErro(`Enviado para ${alvo?.nome}, mas ${r.anexosFalharam} anexo(s) não foram copiados; o original foi mantido.`); return; }
      if (enviando.mover) aoExcluir();
    } catch (e) {
      setEnviando(null);
      setErro(e instanceof ApiError && e.status === 423 || (e instanceof ApiError && e.code === "VAULT_LOCKED")
        ? `Desbloqueie o Cofre de ${alvo?.nome ?? "destino"} (com a senha dele) e tente de novo.`
        : e instanceof ApiError ? e.message : "Não foi possível enviar.");
    }
  }

  async function excluir() {
    if (!id || !tx || tx.id !== id) return;
    setSalvando(true);
    try {
      await vault.transacoes.excluir(id);
      notificar();
      if (slide) {
        const alvo = visiveis[indice + 1] ?? visiveis[indice - 1];
        setExcluidos((e) => new Set(e).add(id));
        setSalvando(false);
        if (alvo) { setDirecao("next"); setId(alvo); } else aoExcluir();
        return;
      }
      aoExcluir();
    } catch (e) {
      setErro(e instanceof ApiError ? e.message : "Não foi possível apagar.");
      setSalvando(false);
    }
  }

  async function fecharComCuidado() {
    if (salvando) return;
    if (sujo && !(await perguntarAntes({ title: "Descartar as alterações?", description: "O que você mudou neste lançamento ainda não foi salvo.", confirmLabel: "Descartar" }))) return;
    aoFechar();
  }

  if (naoEncontrada || !tx) {
    return (
      <div className="px-4 pt-1">
        <button onClick={() => aoFechar()} className="mb-4 text-text-muted" aria-label="Voltar">
          <ChevronLeft />
        </button>
        {naoEncontrada
          ? <EmptyState icon={Receipt} title="Essa transação sumiu." subtitle="Pode ter sido apagada." />
          : <p className="py-10 text-center text-sm text-text-muted" role="status">Carregando...</p>}
      </div>
    );
  }

  return (
    <div ref={raiz} data-modo-slide={slide || undefined} className={aninhado ? "cofre-capture-scope" : "cofre-app cofre-capture-scope"}>
      {bloqueio && <BloqueioReajuste bloqueio={bloqueio} onClose={() => setBloqueio(null)} />}
      <BloqueioGlobal aoResolver={notificar} />
      {dialogoDescarte}
      {enviando && <div className="cofre-envio-backdrop" role="dialog" aria-modal="true" aria-label="Enviar para outra equipe" onMouseDown={(e) => { if (e.target === e.currentTarget && !enviando.ocupado) setEnviando(null); }}>
        <div className="cofre-envio-card">
          <h2>Enviar para outra equipe</h2>
          <div className="cofre-envio-campo"><span>Equipe de destino</span><SeletorDestino destinos={destinos} valor={enviando.destino} desabilitado={enviando.ocupado} aoMudar={(destino) => setEnviando({ ...enviando, destino })} /></div>
          <label className="cofre-envio-mover"><input type="checkbox" checked={enviando.mover} disabled={enviando.ocupado} onChange={(e) => setEnviando({ ...enviando, mover: e.target.checked })} />Mover (apagar daqui depois de enviar)</label>
          <p>Categoria, conta e pagador são casados pelo nome no Cofre de destino. Comprovantes vão junto. O Cofre de destino precisa estar destrancado.</p>
          <div className="cofre-envio-acoes"><button type="button" disabled={enviando.ocupado} onClick={() => setEnviando(null)}>Cancelar</button><button type="button" className="primario" disabled={enviando.ocupado} onClick={() => void enviar()}>{enviando.ocupado ? "Enviando…" : enviando.mover ? "Mover" : "Copiar"}</button></div>
        </div>
      </div>}
      <TransactionForm
        draft={draft}
        setDraft={setDraft}
        onSalvar={() => { void salvar(); }}
        onFechar={() => { void fecharComCuidado(); }}
        transacaoId={tx.id}
        aoAnexarColado={notificar}
        modoSlide={aninhado ? undefined : { ativo: slide, alternar: alternarSlide }}
        slideChave={slide ? tx.id : undefined}
        slideDir={direcao}
        barraSlide={slide ? <BarraSlide posicao={indice >= 0 ? indice + 1 : null} total={visiveis.length} onAnterior={() => ir(-1)} onProximo={() => ir(1)} sujo={sujo} salvoTick={salvoVisivel ? salvoTick : 0} pendente={pendente} onSalvarEIr={() => { void salvarEIr(); }} onDescartarEIr={() => pendente && ir(pendente, true)} onFicar={() => setPendente(null)} salvando={salvando} batida={batida} faltaPagar={resumo.pagar} /> : undefined}
        salvando={salvando}
        eyebrow="EDITAR REGISTRO"
        titulo="Editar lançamento"
        rotuloSalvar="Salvar alterações"
        erro={erro}
        onExcluir={() => { void excluir(); }}
        onDuplicar={duplicar}
        onEnviar={destinos.length ? () => setEnviando({ destino: destinos[0].espaco, mover: false, ocupado: false }) : undefined}
        criadoPor={autoria.nomeDe(tx.criado_por)}
        criadoEm={tx.criado_em ? isoDoSqlite(tx.criado_em) : undefined}
        atualizadoEm={tx.atualizado_em ? isoDoSqlite(tx.atualizado_em) : undefined}
        anexos={comComprovantes ? <div className="cofre-anexos-par"><ComprovantesDaTransacao transacaoId={tx.id} aoMudar={notificar} /><ComprovantesDaTransacao transacaoId={tx.id} aoMudar={notificar} tipo="nota_fiscal" />{(categoriasDeLucros.includes(tx.categoria_id ?? "") || (tx.recibos ?? 0) > 0) && <ComprovantesDaTransacao transacaoId={tx.id} aoMudar={notificar} tipo="recibo_lucros" />}</div> : undefined}
      />
    </div>
  );
}
