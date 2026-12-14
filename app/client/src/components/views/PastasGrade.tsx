import { ArvorePastas } from "@/components/common/ArvorePastas";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronRight, FileText, Folder, FolderInput, FolderPlus, ListChecks, MoreHorizontal, Pencil, StickyNote, Trash2, X } from "lucide-react";
import { useAlvosDeArquivos } from "@/lib/soltar-arquivos";
import { ApiError, pastas as pastasApi } from "@/lib/api";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";
import { avisar } from "@/lib/toast";
import { Dialog } from "@/components/common/Dialog";
import { lerPreferenciasAplicativo, type OrdemPastas } from "@/lib/preferencias-aplicativo";
import { compararPorUso, lerUsoPastas, registrarUsoPasta } from "@/lib/uso-pastas";
import { TOM, misturar } from "@/components/common/MenuSuspenso";
import { IconePorNome } from "@/components/common/IconePorNome";
import { IconeImagem, idDoIconeImagem } from "@/lib/icones-personalizados";

import { EditarPasta } from "./EditarPasta";
import { comPastasOtimistas, reconciliarPastasOtimistas, usePastasOtimistas } from "@/lib/pasta-otimista";

import { mensagemDeErro } from "@/lib/erros";
export interface PastaResumo {
  caminho: string;
  nome: string;
  contagem_itens: number;
  /** Cor (#rrggbb) e ícone (nome do Lucide) escolhidos para a pasta; sem eles vale o ícone de pasta padrão. */
  cor?: string | null;
  icone?: string | null;
  /** Tags padrão das notas e tarefas criadas nesta pasta (as das pastas de cima valem junto, conforme as preferências). */
  tags?: string[] | null;
  descricao?: string | null;
  fixada?: boolean | null;
  prioridade_padrao?: "baixa" | "media" | "alta" | null;
  duracao_padrao_min?: number | null;
}

export interface ItemExplorador {
  tipo: "nota" | "tarefa" | "documento";
  id?: string;
  titulo?: string;
  nome?: string;
  caminho?: string;
  /** O `.md` não segue `note-<Título>.md`/`task-<Título>.md`: aparece em vermelho até ser corrigido na página de problemas. */
  fora_do_padrao?: boolean;
}

interface Props {
  pastas: PastaResumo[];
  /** Identifica o módulo (`notas`/`tarefas`): ocultar pastas vale para todas as telas dele. */
  chave: "notas" | "tarefas" | "tudo";
  titulo?: string;
  corIcone: string;
  aoAbrir: (pasta: PastaResumo) => void;
  /** Arquivos de fora soltos em cima de uma pasta. */
  aoSoltarArquivos?: (pasta: PastaResumo, arquivos: File[]) => void;
  /** Quando presente, mostra o bloco tracejado "Nova pasta". */
  aoCriar?: () => void;
  rotuloCriar?: string;
  /** Espaço da árvore administrada. */
  espaco?: string;
  /** Organização usa linhas de explorador; as telas de conteúdo continuam em grade. */
  visualizacao?: "grade" | "explorador";
  itens?: ItemExplorador[];
  aoAbrirItem?: (item: ItemExplorador, evento: MouseEvent<HTMLButtonElement>) => void;
}

/** Escolha feita no próprio botão. Some quando a pessoa muda o padrão em Configurações (ver `limparEscolhaDePastas`). */
const chaveOcultas = (chave: string) => `ecos:pastas-ocultas:v2:${chave}`;

/** Esquece o que foi escolhido no botão, para o padrão das Configurações valer de novo. */
export function limparEscolhaDePastas() {
  try { (["notas", "tarefas"] as const).forEach((c) => localStorage.removeItem(chaveOcultas(c))); } catch { /* sem armazenamento */ }
}

function lerOcultas(chave: string, padraoOculto: boolean): boolean {
  try {
    const escolha = localStorage.getItem(chaveOcultas(chave));
    return escolha === null ? padraoOculto : escolha === "1";
  } catch {
    return padraoOculto;
  }
}

const DURACAO_MS = 250;
/** Quantas pastas a vista compacta mostra antes de agrupar o resto em "+N". */
const LIMITE_COMPACTA = 8;

/**
 * Olho que abre e fecha: a pálpebra (amêndoa) se achata e a pupila encolhe; ao abrir, volta com uma piscada
 * (leve overshoot). Fechado, o risco diagonal é desenhado por cima.
 */
function Olho({ aberto }: { aberto: boolean }) {
  const mola = "cubic-bezier(0.34, 1.56, 0.64, 1)";
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g style={{ transformBox: "fill-box", transformOrigin: "center", transform: `scaleY(${aberto ? 1 : 0.18})`, transition: `transform 380ms ${aberto ? mola : "cubic-bezier(0.4, 0, 0.2, 1)"}` }}>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      </g>
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" style={{ transformBox: "fill-box", transformOrigin: "center", transform: `scale(${aberto ? 1 : 0})`, opacity: aberto ? 1 : 0, transition: `transform 320ms ${aberto ? mola : "ease-in"}, opacity 200ms ease` }} />
      <path d="M4 4l16 16" pathLength={1} strokeDasharray={1} strokeDashoffset={aberto ? 1 : 0} style={{ transition: `stroke-dashoffset ${aberto ? 200 : 320}ms ease-out ${aberto ? 0 : 120}ms` }} />
    </svg>
  );
}

/** Ícone da pasta: o escolhido sobre a cor escolhida (como nas categorias do Cofre) ou, sem personalização, a pasta padrão. */
function IconePasta({ pasta, tamanho, corIcone }: { pasta: PastaResumo; tamanho: number; corIcone: string }) {
  if (!pasta.cor && !pasta.icone) return <Folder size={tamanho} strokeWidth={1.5} className={`shrink-0 ${corIcone}`} />;
  const cor = pasta.cor || null;
  const imagem = idDoIconeImagem(pasta.icone);
  if (imagem) return <span aria-hidden className="flex shrink-0 items-center justify-center text-text-muted" style={{ width: tamanho, height: tamanho }}><IconeImagem id={imagem} size={tamanho} /></span>;
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center ${cor ? "" : corIcone}`} style={{ width: tamanho, height: tamanho, ...(cor ? { color: cor } : {}) }}>
      {pasta.icone ? <IconePorNome nome={pasta.icone} padrao="Folder" size={tamanho} style={{ strokeWidth: 1.5 }} /> : <Folder size={tamanho} strokeWidth={1.5} />}
    </span>
  );
}

/** A silhueta deixa folhas visíveis quando há conteúdo, como uma pasta de arquivos. */
export function IlustracaoPasta({ pasta, tom, compacta = false, discreta = false }: { pasta: PastaResumo; tom: string; compacta?: boolean; discreta?: boolean }) {
  const cor = pasta.cor || tom;
  return (
    <span aria-hidden className={`relative block shrink-0 ${discreta ? "h-4 w-4 opacity-80" : compacta ? "h-[19px] w-[19px]" : "h-[78px] w-[78px]"}`}>
    <span className="absolute left-0 top-0 block h-[78px] w-[108px] origin-top-left" style={{ transform: discreta ? "scale(0.148, 0.205)" : compacta ? "scale(0.173, 0.24)" : "scaleX(0.722)", filter: discreta ? undefined : `drop-shadow(0 6px 7px ${misturar(cor, 25)})` }}>
      <span className="absolute bottom-1 left-1 right-1 top-5 rounded-xl" style={{ background: `linear-gradient(145deg, ${misturar(cor, 75)}, ${misturar(cor, 35)})` }} />
      <span className="absolute left-1 top-4 h-4 w-12 rounded-t-lg" style={{ backgroundColor: misturar(cor, 65) }} />
      {pasta.contagem_itens > 0 && <>
        <span className="absolute left-5 top-2 h-12 w-9 -rotate-12 rounded-md border border-white/60 bg-white/80 shadow-sm"><span className="absolute left-2 right-2 top-3 h-px bg-slate-400/50" /><span className="absolute left-2 right-3 top-5 h-px bg-slate-400/40" /></span>
        <span className="absolute right-5 top-1 h-12 w-9 rotate-12 rounded-md border border-white/60 bg-white/90 shadow-sm"><span className="absolute left-2 right-2 top-3 h-px bg-slate-400/50" /><span className="absolute left-2 right-3 top-5 h-px bg-slate-400/40" /></span>
      </>}
      <span className="absolute bottom-1 left-0 right-0 flex h-11 items-center justify-center rounded-xl border border-white/35" style={{ background: `linear-gradient(155deg, ${misturar(cor, 50)}, ${misturar(cor, 85)})`, boxShadow: "inset 0 1px 2px rgba(255,255,255,.45), inset 0 -2px 8px rgba(0,0,0,.12)" }}>
        {pasta.icone && <IconePasta pasta={{ ...pasta, cor: null }} tamanho={19} corIcone="text-white" />}
      </span>
    </span>
    </span>
  );
}

/** Atraso escalonado: cada pasta entra um instante depois da anterior; ao ocultar, somem juntas. */
const entrada = (indice: number, oculto: boolean) => ({ transitionDelay: oculto ? "0ms" : `${Math.min(indice, 10) * 25}ms` });

/** Recolhe e expande a altura com animação (grid 0fr→1fr). Fechado, o conteúdo fica inerte para teclado e leitor de tela. */
function Recolhivel({ oculto, cortar, children }: { oculto: boolean; cortar: boolean; children: ReactNode }) {
  return (
    <div className={`grid transition-[grid-template-rows,opacity] ease-out ${oculto ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"}`} style={{ transitionDuration: `${DURACAO_MS}ms` }} aria-hidden={oculto} {...(oculto ? ({ inert: "" } as object) : {})}>
      <div className={`min-h-0 ${oculto || cortar ? "overflow-hidden" : "overflow-visible"}`}>{children}</div>
    </div>
  );
}

/**
 * Pastas em cartões, quantos couberem por linha. O botão do
 * cabeçalho oculta e mostra todas de uma vez — a escolha vale para o módulo
 * inteiro e fica guardada.
 */
export function PastasGrade({ pastas: pastasRecebidas, chave, titulo = "Pastas", corIcone, aoAbrir, aoCriar, rotuloCriar = "Nova pasta", espaco: espacoProp, visualizacao = "grade", itens = [], aoAbrirItem, aoSoltarArquivos }: Props) {
  const alvos = useAlvosDeArquivos();
  const soltarNa = (p: PastaResumo) => (aoSoltarArquivos ? alvos.alvo(p.caminho, (lista) => aoSoltarArquivos(p, lista)) : {});
  // Sem `espaco` explícito vale o espaço que a tela está mostrando; antes caía no Pessoal e apagava/renomeava a pasta errada.
  // Pastas fixadas primeiro (a ordenação é estável: o resto mantém a ordem do servidor).
  const sobrepostas = usePastasOtimistas();
  useEffect(() => reconciliarPastasOtimistas(pastasRecebidas), [pastasRecebidas]);
  const [ordem, setOrdem] = useState<OrdemPastas>(() => lerPreferenciasAplicativo().ordemPastas);
  const pastas = useMemo(() => {
    const uso = ordem === "uso" ? lerUsoPastas() : {};
    const dentro = (a: PastaResumo, b: PastaResumo) => (ordem === "nome" ? a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base" }) : ordem === "itens" ? b.contagem_itens - a.contagem_itens || a.nome.localeCompare(b.nome, "pt-BR") : ordem === "uso" ? compararPorUso(a.caminho, b.caminho, uso) : 0);
    return [...comPastasOtimistas(pastasRecebidas, sobrepostas)].sort((a, b) => Number(!!b.fixada) - Number(!!a.fixada) || dentro(a, b));
  }, [pastasRecebidas, sobrepostas, ordem]);
  const espacoDaTela = useEspacoFiltro();
  const espaco = espacoProp ?? espacoDaTela;
  // Modo intercalado sem equipe escolhida: a lista mistura espaços, então não dá para saber de qual é a pasta.
  const semEspaco = !espaco;
  // No explorador (Organização) a lista também traz os itens: ele abre mostrando tudo, sem seguir o padrão de pastas.
  const padraoOculto = visualizacao === "grade" && !lerPreferenciasAplicativo().pastasVisiveis;
  const [ocultas, setOcultas] = useState(() => lerOcultas(chave, padraoOculto));
  const [estilo, setEstilo] = useState(() => lerPreferenciasAplicativo().estiloPastas);
  // Durante a animação o conteúdo é cortado; depois solta, para o menu de cada pasta não ser cortado.
  const [animando, setAnimando] = useState(false);
  const temporizador = useRef<number>();
  const [menu, setMenu] = useState<string | null>(null);
  const [acao, setAcao] = useState<"renomear" | "mover" | "excluir" | null>(null);
  const [pastaAtiva, setPastaAtiva] = useState<PastaResumo | null>(null);
  const [destinos, setDestinos] = useState<PastaResumo[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // A pasta é a mesma para notas e tarefas: o servidor recusa (409) apagar itens do outro tipo sem confirmação.
  const [excluirTudo, setExcluirTudo] = useState(false);
  const { notificar } = useRefreshBus();
  const [expandidas, setExpandidas] = useState(false);
  // Na vista compacta, muitas subpastas viram "+N": o restante aparece ao clicar, sem empurrar o conteúdo para baixo.
  const pastasVisiveis = estilo === "compacta" && !expandidas && visualizacao === "grade" ? pastas.slice(0, LIMITE_COMPACTA) : pastas;
  const pastasEscondidas = pastas.length - pastasVisiveis.length;
  const abrir = (p: PastaResumo) => { registrarUsoPasta(p.caminho); aoAbrir(p); };
  const tipo = chave === "tarefas" ? "tarefa" : "nota";
  const tom = chave === "tarefas" ? TOM.ciano : TOM.aco;

  useEffect(() => {
    if (acao !== "mover") return;
    pastasApi.listar({ recursivo: true, tipo, espaco }).then((resultado) => setDestinos(resultado.subpastas)).catch(() => setDestinos([]));
  }, [acao, tipo, espaco]);

  useEffect(() => {
    const aoMudarPreferencias = () => {
      const prefs = lerPreferenciasAplicativo();
      setEstilo(prefs.estiloPastas);
      setOrdem(prefs.ordemPastas);
      setOcultas(lerOcultas(chave, visualizacao === "grade" && !prefs.pastasVisiveis));
    };
    window.addEventListener("ecos:preferencias-aplicativo", aoMudarPreferencias);
    return () => { window.removeEventListener("ecos:preferencias-aplicativo", aoMudarPreferencias); window.clearTimeout(temporizador.current); };
  }, [chave, visualizacao]);

  function alternar() {
    const proximo = !ocultas;
    setMenu(null);
    setAnimando(true);
    window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => setAnimando(false), DURACAO_MS + 400);
    setOcultas(proximo);
    try {
      localStorage.setItem(chaveOcultas(chave), proximo ? "1" : "0");
    } catch {
      /* só não persiste */
    }
  }
  function abrirAcao(pasta: PastaResumo, proxima: "renomear" | "mover" | "excluir") {
    if (semEspaco) { setMenu(null); avisar("Escolha um espaço (Pessoal ou uma equipe) para alterar pastas.", "erro"); return; }
    setMenu(null); setPastaAtiva(pasta); setAcao(proxima); setErro(null);
  }
  function fecharAcao() { setAcao(null); setPastaAtiva(null); setErro(null); setExcluirTudo(false); }
  async function mover(destino: string) {
    if (!pastaAtiva || ocupado) return;
    const novoCaminho = destino ? `${destino}/${pastaAtiva.nome}` : pastaAtiva.nome;
    if (novoCaminho === pastaAtiva.caminho || novoCaminho.startsWith(`${pastaAtiva.caminho}/`)) { setErro("Uma pasta não pode ser movida para dentro dela mesma."); return; }
    setOcupado(true); setErro(null);
    try { await pastasApi.renomear({ tipo, espaco, caminho_atual: pastaAtiva.caminho, novo_caminho: novoCaminho }); notificar(); fecharAcao(); avisar("Pasta movida com sucesso.", "sucesso"); }
    catch (e) { setErro(mensagemDeErro(e, "Não foi possível mover a pasta.")); }
    finally { setOcupado(false); }
  }
  async function excluir() {
    if (!pastaAtiva || ocupado) return;
    setOcupado(true); setErro(null);
    try { await pastasApi.excluir({ tipo, espaco, caminho: pastaAtiva.caminho, todos_os_tipos: excluirTudo || undefined }); notificar(); fecharAcao(); avisar("Pasta excluída com sucesso.", "sucesso"); }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && !excluirTudo) setExcluirTudo(true);
      setErro(mensagemDeErro(e, "Não foi possível excluir a pasta. Ela pode precisar estar vazia."));
    }
    finally { setOcupado(false); }
  }

  return (
    <section aria-label={titulo}>
      <div className="mb-2 flex items-center gap-2">
        <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-pressed={!ocultas}
          aria-label={titulo}
          title={ocultas ? `Mostrar ${titulo.toLowerCase()}` : `Ocultar ${titulo.toLowerCase()}`}
          onClick={alternar}
          style={ocultas ? undefined : { color: tom }}
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition-[background-color,color,transform] duration-200 hover:bg-surface-2 active:scale-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 ${ocultas ? "text-text-muted hover:text-text-primary" : ""}`}
        >
          <Olho aberto={!ocultas} />
        </button>
        <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {titulo}
          <span className="ml-1.5 font-mono-value normal-case tracking-normal">{pastas.length}</span>
        </p>
        </div>
      </div>

      {visualizacao === "grade" && (
        <Recolhivel oculto={ocultas} cortar={animando}>
        <div className={`gap-3 pb-1 ${estilo === "compacta" ? "grid grid-cols-2 sm:flex sm:flex-wrap" : "grid"}`} style={estilo === "compacta" ? undefined : { gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 180px), 1fr))" }}>
          {pastasVisiveis.map((p, i) => (
            <div key={p.caminho} {...soltarNa(p)} style={entrada(i, ocultas)} className={`${alvos.sobre === p.caminho ? "ring-2 ring-cyan " : ""}relative flex min-w-0 ${menu === p.caminho ? "z-30" : ""} rounded-card bg-surface-1 transition-[opacity,transform,background-color] duration-[230ms] hover:bg-surface-2 ${estilo === "compacta" ? "h-10 max-w-full !rounded-xl" : "min-h-[124px] border border-border"} ${ocultas ? "scale-95 opacity-0" : "scale-100 opacity-100"}`}>
            <button type="button" onClick={() => abrir(p)} className={`flex min-w-0 flex-1 rounded-card text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 ${estilo === "compacta" ? "items-center gap-2 pl-2.5 pr-9" : "flex-col items-center gap-2 p-4"}`}>
              <IlustracaoPasta pasta={p} tom={tom} compacta={estilo === "compacta"} />
              {estilo === "compacta" ? (
                <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="min-w-0 truncate text-sm font-semibold text-text-primary" title={p.nome}>{p.nome}</span><span className="shrink-0 text-xs text-text-muted">{p.contagem_itens}</span></span>
              ) : (
                <span className="w-full min-w-0 text-center">
                  <span className="line-clamp-2 block break-words font-body text-[15px] font-semibold leading-snug text-text-primary">{p.nome}</span>
                  <span className="mt-0.5 block text-xs text-text-muted">{p.contagem_itens} {p.contagem_itens === 1 ? "item" : "itens"}</span>
                </span>
              )}
            </button>
            <button type="button" aria-label={`Ações para ${p.nome}`} aria-haspopup="menu" aria-expanded={menu === p.caminho} onClick={() => setMenu((atual) => atual === p.caminho ? null : p.caminho)} className={`absolute right-1 flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-3 hover:text-text-primary ${estilo === "compacta" ? "top-1" : "top-2"}`}><MoreHorizontal size={18} /></button>
            {menu === p.caminho && <div role="menu" className="absolute right-2 top-11 z-20 w-44 rounded-xl border border-border bg-surface-1 p-1 shadow-nav"><button type="button" role="menuitem" onClick={() => { setMenu(null); aoAbrir(p); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><Folder size={15} />Editar</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "renomear")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><Pencil size={15} />Personalizar</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "mover")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><FolderInput size={15} />Mover</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "excluir")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-error hover:bg-error/10"><Trash2 size={15} />Excluir</button></div>}
            </div>
          ))}
          {pastasEscondidas > 0 && (
            <button
              type="button"
              aria-expanded={false}
              onClick={() => setExpandidas(true)}
              style={entrada(pastasVisiveis.length, ocultas)}
              className={`flex h-10 items-center justify-center rounded-xl bg-surface-1 px-3 text-sm font-medium text-text-secondary transition-[opacity,transform,background-color,color] duration-[230ms] hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 ${ocultas ? "scale-95 opacity-0" : "scale-100 opacity-100"}`}
            >
              +{pastasEscondidas} {pastasEscondidas === 1 ? "pasta" : "pastas"}
            </button>
          )}
          {estilo === "compacta" && expandidas && pastas.length > LIMITE_COMPACTA && (
            <button
              type="button"
              aria-expanded
              onClick={() => setExpandidas(false)}
              className="flex h-10 items-center justify-center rounded-xl px-3 text-sm text-text-muted hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400"
            >
              Mostrar menos
            </button>
          )}
          {aoCriar && (
            <button
              type="button"
              onClick={aoCriar}
              style={entrada(pastasVisiveis.length, ocultas)}
              className={`flex items-center justify-center gap-2 border border-dashed border-border text-text-muted transition-[opacity,transform,border-color,color] duration-[230ms] hover:border-steel-500/60 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 ${estilo === "compacta" ? "h-10 rounded-xl px-3" : "min-h-[124px] flex-col rounded-card"} ${ocultas ? "scale-95 opacity-0" : "scale-100 opacity-100"}`}
            >
              <FolderPlus size={estilo === "compacta" ? 18 : 22} strokeWidth={1.5} />
              <span className="text-xs font-medium">{rotuloCriar}</span>
            </button>
          )}
        </div>
        </Recolhivel>
      )}
      {visualizacao === "explorador" && !ocultas && (
        <div className="overflow-hidden rounded-2xl border border-border bg-surface-1">
          <div className="flex min-h-11 items-center border-b border-border bg-surface-2/60 px-3 text-xs font-medium text-text-muted"><span className="flex-1">Nome</span><span className="hidden sm:block sm:w-24">Tipo</span><span className="w-8" /></div>
          {pastas.map((p) => <div key={p.caminho} className="group relative flex min-h-12 items-center border-b border-border px-3 last:border-b-0 hover:bg-surface-2"><button type="button" onClick={() => aoAbrir(p)} className="flex min-w-0 flex-1 items-center gap-3 text-left"><IlustracaoPasta pasta={p} tom={tom} discreta /><span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">{p.nome}</span><span className="hidden text-xs text-text-muted sm:block sm:w-24">{p.contagem_itens} {p.contagem_itens === 1 ? "item" : "itens"}</span><ChevronRight size={16} className="text-text-muted" /></button><button type="button" aria-label={`Ações para ${p.nome}`} aria-haspopup="menu" aria-expanded={menu === p.caminho} onClick={() => setMenu((atual) => atual === p.caminho ? null : p.caminho)} className="ml-1 flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-3 hover:text-text-primary"><MoreHorizontal size={18} /></button>{menu === p.caminho && <div role="menu" className="absolute right-3 top-10 z-20 w-44 rounded-xl border border-border bg-surface-1 p-1 shadow-nav"><button type="button" role="menuitem" onClick={() => { setMenu(null); aoAbrir(p); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><Folder size={15} />Editar</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "renomear")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><Pencil size={15} />Personalizar</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "mover")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2"><FolderInput size={15} />Mover</button><button type="button" role="menuitem" onClick={() => abrirAcao(p, "excluir")} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-error hover:bg-error/10"><Trash2 size={15} />Excluir</button></div>}</div>)}
          {itens.map((item, indice) => { const Icone = item.tipo === "nota" ? StickyNote : item.tipo === "tarefa" ? ListChecks : FileText; const nome = item.titulo ?? item.nome ?? "Sem nome"; return <button key={`${item.tipo}:${item.id ?? item.caminho ?? indice}`} type="button" onClick={(evento) => aoAbrirItem?.(item, evento)} title={item.fora_do_padrao ? "Nome de arquivo fora do padrão: corrija em Configurações › Problemas de arquivos" : undefined} data-fora-do-padrao={item.fora_do_padrao || undefined} className="flex min-h-12 w-full items-center gap-3 border-b border-border px-3 text-left last:border-b-0 hover:bg-surface-2"><Icone size={18} strokeWidth={1.65} className={item.fora_do_padrao ? "text-error" : "text-text-secondary"} /><span className={`min-w-0 flex-1 truncate text-sm ${item.fora_do_padrao ? "text-error" : "text-text-primary"}`}>{nome}</span><span className={`hidden text-xs sm:block sm:w-24 ${item.fora_do_padrao ? "text-error" : "capitalize text-text-muted"}`}>{item.fora_do_padrao ? "fora do padrão" : item.tipo === "documento" ? "arquivo" : item.tipo}</span><ChevronRight size={16} className="text-text-muted" /></button>; })}
          {!pastas.length && !itens.length && <p className="px-4 py-8 text-center text-sm text-text-muted">Esta pasta está vazia.</p>}
          {aoCriar && <button type="button" onClick={aoCriar} className="flex min-h-12 w-full items-center gap-3 px-3 text-left text-sm font-medium text-steel-300 hover:bg-surface-2"><FolderPlus size={18} />{rotuloCriar}</button>}
        </div>
      )}
      {acao === "renomear" && pastaAtiva && <EditarPasta pasta={pastaAtiva} tipo={tipo} espaco={espaco} aoFechar={fecharAcao} aoSalvar={() => undefined} />}
      {(acao === "mover" || acao === "excluir") && pastaAtiva && (
        <Dialog rotuloId="pasta-acao-titulo" onFechar={fecharAcao}>
          <div className="w-full max-w-sm rounded-2xl border border-border bg-surface-1 p-5 shadow-nav">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 id="pasta-acao-titulo" className="font-semibold text-text-primary">{acao === "mover" ? "Mover pasta" : "Excluir pasta"}</h2>
              <button type="button" onClick={fecharAcao} className="flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary hover:bg-surface-2" aria-label="Fechar"><X size={17} /></button>
            </div>
            {acao === "mover" && <><p className="mb-3 text-sm text-text-secondary">Escolha qualquer pasta na árvore como destino para <span className="font-medium text-text-primary">{pastaAtiva.nome}</span>.</p><div className="max-h-[min(60dvh,28rem)] space-y-1 overflow-y-auto"><button type="button" disabled={ocupado} onClick={() => void mover("")} className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2">Raiz</button><ArvorePastas opcoes={destinos.filter((d) => d.caminho !== pastaAtiva.caminho && !d.caminho.startsWith(`${pastaAtiva.caminho}/`)).map((p) => ({ valor: p.caminho, rotulo: p.nome, pasta: true }))} valores={[]} onSelect={(p) => { if (!ocupado) void mover(p); }} /></div></>}
            {acao === "excluir" && <><p className="text-sm text-text-secondary">Excluir <span className="font-medium text-text-primary">{pastaAtiva.nome}</span>? A pasta precisa estar vazia.</p><button type="button" disabled={ocupado} onClick={() => void excluir()} className="mt-4 flex min-h-10 items-center gap-2 rounded-lg bg-error px-3 text-sm font-medium text-on-accent disabled:opacity-40"><Trash2 size={16} />{excluirTudo ? "Excluir tudo" : "Excluir pasta"}</button></>}
            {erro && <p role="alert" className="mt-3 text-sm text-error">{erro}</p>}
          </div>
        </Dialog>
      )}
    </section>
  );
}
