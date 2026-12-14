import { abrirPastaNosArquivos } from "../../desktop/navegacao-abas";
import { CLASSE_ITEM_ARQUIVADO } from "@/lib/aparencia-arquivada";
import { useWorkspaceAcoesOpcional } from "../../desktop/workspace-store";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as PointerReact } from "react";
import { useSearchParams } from "react-router-dom";
import { Archive, ArchiveRestore, ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpDown, CalendarDays, Check, CheckCheck, ChevronDown, ChevronRight, ChevronsDownUp, CircleDot, Download, ExternalLink, FileDown, FileText, Flag, FolderInput, FolderOpen, FolderPlus, HardDrive, LayoutGrid, List, Lock, LockOpen, MoreHorizontal, Paperclip, Pencil, PencilLine, RotateCcw, RotateCw, Search, SlidersHorizontal, Tag, Tags, Trash2, Upload, Users, Workflow, X } from "lucide-react";
import { EditarPasta } from "@/components/views/EditarPasta";
import { arquivos, pastas as pastasApi, seguro, tarefas, ApiError, type ArquivoExplorador, type PastaExplorador } from "@/lib/api";
import { COLUNAS_ARQUIVOS, useColunasArquivos } from "@/lib/colunas-arquivos";
import { DesbloquearPastaDialog, TrancarPastaDialog } from "@/components/common/DialogosPastaTrancada";
import { assinaturaSeguro, publicarEstadoSeguro, trancaQueCobre, usePastasTrancadas } from "@/lib/pastas-trancadas";
import { EstadoCarregando } from "@/components/common/EstadoCarregando";
import { EstadoErro } from "@/components/common/EstadoErro";
import { ConfirmDeleteDialog } from "@/components/common/ConfirmDeleteDialog";
import { Dialog } from "@/components/common/Dialog";
import { MenuSuspenso } from "@/components/common/MenuSuspenso";
import { ESTADO_VAZIO, PASTAS_INDEXADAS, PESO_PRIORIDADE, estadoInicial, filtrar, filtrosAtivos, type EstadoFiltros, type ItemFiltravel } from "@/components/views/filtros/modelo";
import { MenuExplorador, type ItemMenuExplorador } from "@/desktop/MenuExplorador";
import { MoverExplorador, type ItemParaMover } from "@/desktop/MoverExplorador";
import { RevisarMidias } from "@/components/files/RevisarMidias";
import { LARGURA_MINIATURA, MiniaturaItem } from "@/components/files/MiniaturaItem";
import { anexoComoArquivo, BadgeAnexos, rotaDoAnexo } from "@/components/files/Anexos";
import { extensaoDe, IconeArquivo, IconePasta, selo, useMarcasArquivo } from "@/lib/icones-arquivo";
import { IlustracaoPasta } from "@/components/views/PastasGrade";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";
import { useIsDesktop } from "@/lib/use-viewport";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { BarraSelecaoArquivos, type PainelBarra } from "./BarraSelecaoArquivos";
import { useAcoesEmLote } from "./acoes-em-lote";
import { useModoExplorador } from "@/lib/use-modo-explorador";
import { useArvoreLateralVisivel } from "@/desktop/arvore-lateral";
import { lerPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { mensagemDeErro } from "@/lib/erros";
import { avisar } from "@/lib/toast";
import { aoPressionarItem } from "@/lib/arraste-itens";
import { FiltrosExplorador } from "./FiltrosExplorador";
import { reunirPastas, type ConteudoPasta } from "./pastas-explorador";

/** Tipo de dado do arrastar-e-soltar interno: a lista de caminhos lógicos sendo movidos. */
/** Mesmo limite do servidor por arquivo. */
const LIMITE_ENVIO = 120 * 1024 * 1024;
const CHAVE_VISTA = "ecos.arquivos.vista.v1";

type Vista = "lista" | "grade";
const ORDENS = [
  { valor: "nome", rotulo: "Nome", icone: ArrowDownAZ },
  { valor: "tipo", rotulo: "Tipo", icone: FileText },
  { valor: "tamanho", rotulo: "Tamanho", icone: HardDrive },
  { valor: "modificado", rotulo: "Modificado", icone: PencilLine },
  { valor: "status", rotulo: "Status", icone: CircleDot },
  { valor: "prioridade", rotulo: "Prioridade", icone: Flag },
  { valor: "tags", rotulo: "Tags", icone: Tags },
  { valor: "prazo", rotulo: "Prazo", icone: CalendarDays },
  { valor: "proprietario", rotulo: "Proprietário", icone: Users },
] as const;
type ChaveOrdem = typeof ORDENS[number]["valor"];
interface PreferenciaVista { vista: Vista; chave: ChaveOrdem; dir: 1 | -1 }

/** Como a pessoa quer ver a pasta (lista ou grade) e a ordem: fica neste aparelho. */
function lerVista(): PreferenciaVista {
  const padrao: PreferenciaVista = { vista: "lista", chave: "nome", dir: 1 };
  try {
    const s = JSON.parse(localStorage.getItem(CHAVE_VISTA) ?? "null") as Partial<PreferenciaVista> | null;
    if (!s) return padrao;
    return {
      vista: s.vista === "grade" ? s.vista : "lista", // "canvas" antigo cai em lista
      chave: ORDENS.find((opcao) => opcao.valor === s.chave)?.valor ?? padrao.chave,
      dir: s.dir === -1 ? -1 : 1,
    };
  } catch { return padrao; }
}

interface Linha {
  caminho: string;
  nome: string;
  pasta: boolean;
  arquivo?: ArquivoExplorador;
  info?: PastaExplorador;
}

const pai = (caminho: string) => (caminho.includes("/") ? caminho.slice(0, caminho.lastIndexOf("/")) : "");
const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Soltar `itens` em `destino` não faz sentido: já estão lá, ou é uma pasta para dentro dela mesma. */
function destinoInvalido(itens: string[], destino: string) {
  return itens.every((i) => pai(i) === destino) || itens.some((i) => destino === i || destino.startsWith(`${i}/`));
}

/** Nota e tarefa aparecem pelo título; o resto, pelo nome do arquivo (o nome de verdade fica na dica). */
function nomeExibido(l: Linha) {
  return l.arquivo && (l.arquivo.tipo === "nota" || l.arquivo.tipo === "tarefa") && l.arquivo.titulo ? l.arquivo.titulo : l.nome;
}

function itemParaFiltro(linha: Linha, espaco: string): ItemFiltravel & { linha: Linha } {
  const arquivo = linha.arquivo;
  const pasta = pai(linha.caminho);
  const base = { linha, espaco, titulo: nomeExibido(linha), tags: arquivo?.tags ?? linha.info?.tags ?? undefined };
  if (linha.pasta) return { ...base, tipo: "pasta", pasta: linha.caminho };
  if (!arquivo?.tipo) return { ...base, tipo: "arquivo", pasta };
  const dono = arquivo.criado_por_nome
    ? { id: arquivo.criado_por ?? null, nome: arquivo.criado_por_nome }
    : undefined;
  if (arquivo.tipo === "nota") return { ...base, tipo: "nota", pastaId: pasta, dono, status: arquivo.status === "arquivada" ? "arquivada" : undefined };
  return {
    ...base, tipo: "tarefa", pasta, dono,
    status: arquivo.status ?? "pendente",
    prioridade: arquivo.prioridade,
    scheduledAt: arquivo.scheduled_at,
    dueDate: arquivo.due_date,
  };
}

function rotuloDe(linha: Linha) {
  if (linha.pasta) return "Pasta";
  const a = linha.arquivo!;
  if (a.tipo === "nota") return "Nota";
  if (a.tipo === "tarefa") return "Tarefa";
  return { markdown: "Markdown", pdf: "PDF", texto: "Texto", imagem: "Imagem", audio: "Áudio", video: "Vídeo", outro: "Arquivo" }[a.categoria];
}

function tamanho(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Dia do prazo (AAAA-MM-DD…) como dd/mm/aaaa, sem passar por fuso horário. */
const dia = (iso?: string | null) => { const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
const ROTULO_STATUS = { pendente: "Pendente", concluida: "Concluída", arquivada: "Arquivada" } as const;
const ROTULO_PRIORIDADE = { alta: "Alta", media: "Média", baixa: "Baixa" } as const;
const COR_PRIORIDADE = { alta: "text-error", media: "text-warning", baixa: "text-text-muted" } as const;

const quando = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "");

/** Nota/tarefa renomeiam pelo título (o arquivo segue o padrão); o resto, pelo nome do arquivo. */
const pelo_titulo = (linha: Linha) => !!linha.arquivo?.id && (linha.arquivo.tipo === "nota" || linha.arquivo.tipo === "tarefa");

interface NomeDialogProps {
  titulo: string;
  rotulo: string;
  inicial: string;
  botao: string;
  ocupadoTexto: string;
  dica?: string;
  /** Seleciona só até aqui ao abrir (ex.: o nome sem a extensão). */
  selecionarAte?: number;
  onFechar: () => void;
  /** Devolve a mensagem de erro, ou `null` se deu certo. */
  onSalvar: (valor: string) => Promise<string | null>;
}

function NomeDialog({ titulo, rotulo, inicial, botao, ocupadoTexto, dica, selecionarAte, onFechar, onSalvar }: NomeDialogProps) {
  const id = useId();
  const [valor, setValor] = useState(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const campo = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = campo.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(0, selecionarAte ?? inicial.length);
  }, [inicial, selecionarAte]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!valor.trim() || (inicial && valor.trim() === inicial)) { onFechar(); return; }
    setOcupado(true);
    setErro(await onSalvar(valor.trim()));
    setOcupado(false);
  }

  return (
    <Dialog rotuloId={`${id}-t`} onFechar={() => !ocupado && onFechar()}>
      <form onSubmit={enviar} className="w-full max-w-md rounded-2xl border border-border bg-surface-1 p-5">
        <h2 id={`${id}-t`} className="mb-3 text-lg font-semibold text-text-primary">{titulo}</h2>
        <label htmlFor={`${id}-c`} className="mb-1 block text-xs font-medium text-text-muted">{rotulo}</label>
        <input id={`${id}-c`} ref={campo} value={valor} onChange={(e) => { setValor(e.target.value); setErro(null); }} disabled={ocupado} className="w-full rounded-xl border border-border bg-surface-2 px-3 py-2.5 text-sm text-text-primary outline-none focus:border-steel-400" />
        {dica && <p className="mt-2 text-xs text-text-muted">{dica}</p>}
        {erro && <p role="alert" className="mt-2 text-sm text-error">{erro}</p>}
        <div className="mt-5 flex gap-3">
          <button type="button" disabled={ocupado} onClick={onFechar} className="min-h-11 flex-1 rounded-xl bg-surface-2 px-4 text-sm font-medium text-text-primary disabled:opacity-40">Cancelar</button>
          <button type="submit" disabled={ocupado || !valor.trim()} className="min-h-11 flex-1 rounded-xl bg-steel-500 px-4 text-sm font-semibold text-white disabled:opacity-40">{ocupado ? ocupadoTexto : botao}</button>
        </div>
      </form>
    </Dialog>
  );
}

function RenomearDialog({ linha, onFechar, onSalvar }: { linha: Linha; onFechar: () => void; onSalvar: (novo: string) => Promise<string | null> }) {
  const titulo = pelo_titulo(linha);
  const inicial = titulo ? linha.arquivo!.titulo ?? linha.nome : linha.nome;
  // Seleciona o nome sem a extensão, como no explorador do sistema.
  const ponto = !titulo && !linha.pasta ? inicial.lastIndexOf(".") : -1;
  const oQue = linha.pasta ? "pasta" : titulo ? (linha.arquivo!.tipo === "nota" ? "nota" : "tarefa") : "arquivo";
  return (
    <NomeDialog
      titulo={`Renomear ${oQue}`}
      rotulo={titulo ? "Título" : "Nome"}
      inicial={inicial}
      botao="Renomear"
      ocupadoTexto="Renomeando…"
      dica={titulo ? "O arquivo passa a se chamar pelo título, e os links para ela são atualizados." : undefined}
      selecionarAte={ponto > 0 ? ponto : undefined}
      onFechar={onFechar}
      onSalvar={onSalvar}
    />
  );
}

/** Renomear no próprio lugar, como no explorador do Windows: Enter confirma, Esc cancela e clicar fora confirma. */
function NomeEmLinha({ linha, centralizado, onFechar, onSalvar }: { linha: Linha; centralizado: boolean; onFechar: () => void; onSalvar: (novo: string) => Promise<string | null> }) {
  const titulo = pelo_titulo(linha);
  const inicial = titulo ? linha.arquivo!.titulo ?? linha.nome : linha.nome;
  const campo = useRef<HTMLInputElement>(null);
  const [valor, setValor] = useState(inicial);
  const encerrado = useRef(false);
  useEffect(() => {
    const el = campo.current;
    if (!el) return;
    el.focus();
    // Seleciona o nome sem a extensão, como no explorador do sistema.
    const ponto = !titulo && !linha.pasta ? inicial.lastIndexOf(".") : -1;
    el.setSelectionRange(0, ponto > 0 ? ponto : inicial.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirmar() {
    if (encerrado.current) return;
    encerrado.current = true;
    const novo = valor.trim();
    if (!novo || novo === inicial) { onFechar(); return; }
    const erro = await onSalvar(novo);
    if (erro) { encerrado.current = false; avisar(erro, "erro"); campo.current?.focus(); }
  }

  return (
    <input ref={campo} value={valor} style={{ outline: "none", boxShadow: "none", fieldSizing: "content", width: centralizado || (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) ? undefined : `${Math.max(valor.length + 2, 10)}ch` } as React.CSSProperties} aria-label={titulo ? "Título" : "Nome"} onChange={(e) => setValor(e.target.value)} onBlur={() => void confirmar()}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); void confirmar(); }
        else if (e.key === "Escape") { e.preventDefault(); encerrado.current = true; onFechar(); }
      }}
      className={`${centralizado ? "" : "self-start"} max-w-full min-w-[10ch] rounded-none border-0 border-b-2 border-cyan bg-transparent px-1 py-0.5 text-sm text-text-primary outline-none focus:border-cyan ${centralizado ? "text-center" : ""}`} />
  );
}

/**
 * Explorador de arquivos: a árvore única do espaço (notas, tarefas e qualquer outro arquivo nas mesmas pastas).
 * Desktop: barra de caminho e ferramentas no topo, conteúdo em lista ou grade, seleção com Ctrl/Shift e mover
 * arrastando; com o Modo explorador ligado a árvore fica no menu lateral e esta tela mostra só a pasta aberta
 * (`?pasta=` na rota). Mobile: navega e abre com um toque.
 */
export function ArquivosScreen() {
  const desktop = useIsDesktop();
  const modoExplorador = useModoExplorador();
  const arvoreLateral = useArvoreLateralVisivel();
  /** Com o Modo explorador a árvore mora no menu lateral: aqui não repete. */
  const comArvore = desktop && !modoExplorador;
  const abrirDocumento = useAbrirDocumento();
  const { versao, notificar } = useRefreshBus();
  const receber = useReceberArquivos();
  const espaco = useEspacoFiltro() ?? "pessoal";
  const { icones: iconesExtensao, marca, colorirPrioridade } = useMarcasArquivo();
  const [params, setParams] = useSearchParams();
  const pastaAtual = params.get("pasta") ?? "";
  const setPastaAtual = useCallback((p: string) => setParams(p ? { pasta: p } : {}), [setParams]);
  const [conteudoCarregado, setConteudo] = useState<{
    espaco: string; pasta: string; pastas: PastaExplorador[]; arquivos: ArquivoExplorador[];
  } | null>(null);
  const conteudo = conteudoCarregado?.pasta === pastaAtual && conteudoCarregado.espaco === espaco ? conteudoCarregado : null;
  const [arvore, setArvore] = useState<string[]>([]);
  const [abertas, setAbertas] = useState<Set<string>>(new Set());
  const [selecao, setSelecao] = useState<Set<string>>(new Set());
  const [revisandoMidias, setRevisandoMidias] = useState(false);
  const [anexosAbertos, setAnexosAbertos] = useState<Set<string>>(new Set());
  const alternarAnexos = (c: string) => setAnexosAbertos((a) => { const n = new Set(a); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const [ancora, setAncora] = useState<string | null>(null);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const estadoSeguro = usePastasTrancadas();
  const [pastaBloqueada, setPastaBloqueada] = useState(false);
  const [trancando, setTrancando] = useState<string | null>(null);
  const [destrancando, setDestrancando] = useState<{ pasta: string; propria: boolean } | null>(null);
  const [renomeando, setRenomeando] = useState<Linha | null>(null);
  const [pastaEmEdicao, setPastaEmEdicao] = useState<PastaExplorador | null>(null);
  const [excluindo, setExcluindo] = useState<string[] | null>(null);
  const [apagando, setApagando] = useState(false);
  const [criandoPasta, setCriandoPasta] = useState(false);
  const [movendo, setMovendo] = useState<string[] | null>(null);
  const [enviando, setEnviando] = useState<{ feitos: number; total: number } | null>(null);
  const [menuCtx, setMenuCtx] = useState<{ x: number; y: number; linha: Linha } | null>(null);
  const [painelBarra, setPainelBarra] = useState<PainelBarra>(null);
  const seletorArquivos = useRef<HTMLInputElement>(null);
  const cartao = useRef<HTMLDivElement>(null);
  const [alturaLista, setAlturaLista] = useState<number | null>(null);
  const [retangulo, setRetangulo] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const ignorarClique = useRef(false);
  const [resumo, setResumo] = useState<{ pastas: number; arquivos: number; notas: number; tarefas: number; midias: number; bytes: number } | null>(null);
  const [menuVazio, setMenuVazio] = useState<{ x: number; y: number } | null>(null);
  const [editandoCaminho, setEditandoCaminho] = useState(false);
  // Config por dispositivo (Aparência › Pastas): sugestões na barra de endereço. Lida ao abrir a barra, sempre em dia.
  const [comSugestoes, setComSugestoes] = useState(() => lerPreferenciasAplicativo().arquivosSugestoesCaminho);
  const [padraoTarefas, setPadraoTarefas] = useState(() => estadoInicial(true));
  const [concluidaVerde, setConcluidaVerde] = useState(() => lerPreferenciasAplicativo().concluidasEstilo === "riscada-verde");
  const [miniatura, setMiniatura] = useState(() => lerPreferenciasAplicativo().arquivosMiniatura);
  useEffect(() => {
    const atualizar = () => {
      setMiniatura(lerPreferenciasAplicativo().arquivosMiniatura);
      setConcluidaVerde(lerPreferenciasAplicativo().concluidasEstilo === "riscada-verde");
      setComSugestoes(lerPreferenciasAplicativo().arquivosSugestoesCaminho);
      setPadraoTarefas(estadoInicial(true));
    };
    window.addEventListener("ecos:preferencias-aplicativo", atualizar);
    return () => window.removeEventListener("ecos:preferencias-aplicativo", atualizar);
  }, []);
  const [textoCaminho, setTextoCaminho] = useState("");
  const [todasPastas, setTodasPastas] = useState<string[]>([]);
  const [sugIdx, setSugIdx] = useState(-1);
  const [erroCaminho, setErroCaminho] = useState<string | null>(null);
  const [cache, setCache] = useState<Record<string, { pastas: PastaExplorador[]; arquivos: ArquivoExplorador[] }>>({});
  const carregandoArvore = useRef(new Set<string>());
  const [filtro, setFiltro] = useState("");
  const [filtroPasta, setFiltroPasta] = useState("");
  const [filtrosEscolhidos, setFiltrosEscolhidos] = useState<Partial<EstadoFiltros> | null>(null);
  const [catalogoPastas, setCatalogoPastas] = useState<{ escopo: string; caminhos: string[] } | null>(null);
  const [consultaPastas, setConsultaPastas] = useState<{ escopo: string; conteudo?: ConteudoPasta; erro?: string } | null>(null);
  const pastasSelecionadas = filtrosEscolhidos?.pastas ?? ESTADO_VAZIO.pastas;
  const pastasIndexadas = pastasSelecionadas.includes(PASTAS_INDEXADAS);
  const visaoCombinada = desktop && modoExplorador && pastasSelecionadas.length > 0;
  const escopoPasta = JSON.stringify([espaco, pastaAtual]);
  const escopoCombinado = JSON.stringify([escopoPasta, versao, pastasSelecionadas]);
  const resultadoCombinado = consultaPastas?.escopo === escopoCombinado ? consultaPastas : null;
  const conteudoVisivel = visaoCombinada ? resultadoCombinado?.conteudo : conteudo;
  const erroVisivel = visaoCombinada ? resultadoCombinado?.erro : erro;
  // A lista ocupa exatamente o que sobra da tela (a página não rola; rola só a lista).
  useEffect(() => {
    const medir = () => { const el = cartao.current; if (el) setAlturaLista(Math.max(240, window.innerHeight - el.getBoundingClientRect().top - 8)); };
    medir();
    window.addEventListener("resize", medir);
    return () => window.removeEventListener("resize", medir);
  }, [desktop, conteudoVisivel, erroVisivel]);
  const { colunas: idsColunas, checkboxTarefa } = useColunasArquivos();
  const colunas = useMemo(() => idsColunas.map((id) => COLUNAS_ARQUIVOS.find((c) => c.id === id)!), [idsColunas]);
  /** Nome flexível + colunas escolhidas + coluna das ações. */
  const modeloColunas = `minmax(0,1fr) ${colunas.map((c) => c.largura).join(" ")} 32px`.replace("  ", " ");
  /** Com a coluna Status à vista, o selo "Arquivada" ao lado do nome seria repetido. */
  const colunaStatusVisivel = desktop && idsColunas.includes("status");
  const [vista, setVista] = useState<PreferenciaVista>(lerVista);
  const alterarVista = (patch: Partial<PreferenciaVista>) => setVista((atual) => {
    const proxima = { ...atual, ...patch };
    try { localStorage.setItem(CHAVE_VISTA, JSON.stringify(proxima)); } catch { /* só conveniência */ }
    return proxima;
  });

  // Trocar de espaço volta à raiz, mas abrir a tela já numa pasta (`?pasta=`) não é uma troca.
  const espacoAnterior = useRef(espaco);
  useEffect(() => {
    if (espacoAnterior.current === espaco) return;
    espacoAnterior.current = espaco;
    setPastaAtual("");
  }, [espaco, setPastaAtual]);

  // Outra pasta, outra seleção e outro filtro.
  useEffect(() => {
    setSelecao(new Set());
    setAncora(null);
    setFiltroPasta("");
    setFiltrosEscolhidos(null);
    setMenuCtx(null);
  }, [pastaAtual, espaco, modoExplorador]);

  useEffect(() => {
    setSelecao(new Set());
    setAncora(null);
  }, [padraoTarefas.status]);

  useEffect(() => {
    let vivo = true;
    setErro(null);
    setPastaBloqueada(false);
    arquivos.listar({ espaco, pasta: pastaAtual })
      .then((r) => {
        if (!vivo) return;
        setConteudo({ ...r, espaco, pasta: pastaAtual });
      })
      .catch((e) => { if (!vivo) return; setPastaBloqueada(e instanceof ApiError && e.code === "FOLDER_LOCKED"); setErro(mensagemDeErro(e, "Não foi possível abrir a pasta.")); });
    return () => { vivo = false; };
  }, [espaco, pastaAtual, versao]);
  // Pasta que abre ou fecha (aqui ou em outra tela): a lista é lida de novo.
  const assinatura = assinaturaSeguro(estadoSeguro);
  const primeiraAssinatura = useRef(assinatura);
  useEffect(() => { if (primeiraAssinatura.current !== assinatura) { primeiraAssinatura.current = assinatura; notificar(); } }, [assinatura, notificar]);

  useEffect(() => {
    if (!desktop || !modoExplorador) return;
    let vivo = true;
    pastasApi.listar({ espaco, pasta_pai: pastaAtual, recursivo: true }).then((r) => {
      if (vivo) setCatalogoPastas({ escopo: escopoPasta, caminhos: r.subpastas.map((pasta) => pasta.caminho) });
    }).catch(() => undefined); // As subpastas diretas continuam disponíveis pela listagem de arquivos.
    return () => { vivo = false; };
  }, [desktop, modoExplorador, espaco, pastaAtual, escopoPasta, versao]);

  useEffect(() => {
    if (!visaoCombinada) return;
    let vivo = true;
    reunirPastas(espaco, pastasIndexadas ? [pastaAtual] : pastasSelecionadas, pastasIndexadas, () => vivo)
      .then((resultado) => { if (vivo) setConsultaPastas({ escopo: escopoCombinado, conteudo: resultado }); })
      .catch((e) => { if (vivo) setConsultaPastas({ escopo: escopoCombinado, erro: mensagemDeErro(e, "Não foi possível reunir as pastas.") }); });
    return () => { vivo = false; };
  }, [visaoCombinada, espaco, pastaAtual, pastasSelecionadas, pastasIndexadas, escopoCombinado]);

  useEffect(() => {
    if (!conteudoVisivel) return;
    const existentes = new Set([...conteudoVisivel.pastas, ...conteudoVisivel.arquivos].map((item) => item.caminho));
    setSelecao((atual) => new Set([...atual].filter((caminho) => existentes.has(caminho))));
  }, [conteudoVisivel]);

  // Totais da pasta com tudo o que há dentro (subpastas incluídas), para o rodapé.
  useEffect(() => {
    if (!desktop) return;
    let vivo = true;
    arquivos.resumo({ espaco, pasta: pastaAtual }).then((r) => vivo && setResumo(r)).catch(() => vivo && setResumo(null));
    return () => { vivo = false; };
  }, [desktop, espaco, pastaAtual, versao]);

  useEffect(() => {
    if (!comArvore) return;
    let vivo = true;
    pastasApi.listar({ recursivo: true, espaco }).then((r) => vivo && setArvore(r.subpastas.map((p) => p.caminho).sort((a, b) => a.localeCompare(b, "pt-BR")))).catch(() => undefined);
    return () => { vivo = false; };
  }, [espaco, versao, comArvore]);

  // Conteúdo de cada pasta já vista, para a árvore lateral mostrar arquivos além de pastas. Carrega sob demanda: a
  // raiz, as pastas expandidas e, com o filtro preenchido, todas (para a busca alcançar a árvore inteira).
  useEffect(() => { setCache({}); }, [espaco, versao]);
  useEffect(() => {
    if (!comArvore) return;
    const querer = new Set(["", ...abertas, ...(filtro.trim() ? arvore : [])]);
    const faltando = [...querer].filter((p) => !(p in cache) && !carregandoArvore.current.has(p));
    if (!faltando.length) return;
    faltando.forEach((p) => carregandoArvore.current.add(p));
    Promise.all(faltando.map((p) => arquivos.listar({ espaco, pasta: p }).then((r) => [p, r] as const).catch(() => [p, { pastas: [] as PastaExplorador[], arquivos: [] as ArquivoExplorador[] }] as const)))
      .then((rs) => {
        rs.forEach(([p]) => carregandoArvore.current.delete(p));
        setCache((c) => ({ ...c, ...Object.fromEntries(rs.map(([p, r]) => [p, { pastas: r.pastas, arquivos: r.arquivos }])) }));
      });
  }, [abertas, cache, espaco, filtro, arvore, comArvore]);

  // A pasta aberta fica visível na árvore: os ancestrais dela se expandem.
  useEffect(() => {
    if (!pastaAtual) return;
    setAbertas((atual) => {
      const proximo = new Set(atual);
      let p = pastaAtual;
      while (p) { proximo.add(p); p = pai(p); }
      return proximo;
    });
  }, [pastaAtual]);

  const linhas: Linha[] = useMemo(() => conteudoVisivel ? [
    ...conteudoVisivel.pastas.map((p) => ({ caminho: p.caminho, nome: p.nome, pasta: true, info: p })),
    ...conteudoVisivel.arquivos.map((a) => ({ caminho: a.caminho, nome: a.nome, pasta: false, arquivo: a })),
  ] : [], [conteudoVisivel]);
  const arquivosMarcados = useMemo(() => linhas.filter((l) => !l.pasta && l.arquivo && selecao.has(l.caminho)).map((l) => l.arquivo!), [linhas, selecao]);
  const emLote = useAcoesEmLote({
    arquivosMarcados, espaco,
    aoAplicar: (limpar) => { if (limpar) setSelecao(new Set()); notificar(); },
    aoTerminar: () => setPainelBarra(null),
    aoOtimista: (caminhos, alterar) => setConteudo((c) => c && {
      ...c,
      arquivos: alterar ? c.arquivos.map((a) => (caminhos.has(a.caminho) ? alterar(a) : a)) : c.arquivos.filter((a) => !caminhos.has(a.caminho)),
    }),
  });

  // Com itens marcados: Esc (sem menu ou janela abertos) ou um clique fora da lista, da barra e dos menus encerra a seleção.
  const temSelecao = selecao.size > 0;
  useEffect(() => {
    if (!desktop || !temSelecao) return;
    const COBERTURA = '[role=menu],[role=dialog],[role=listbox],.ecos-documento-camada > *';
    // Menus não seguram o Esc: ele fecha o menu e encerra a seleção de uma vez.
    const JANELAS = '[role=dialog],[role=listbox],.ecos-documento-camada > *';
    const tecla = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(JANELAS) || (e.target as HTMLElement | null)?.closest?.("input,textarea")) return;
      setSelecao(new Set());
    };
    const clique = (e: globalThis.MouseEvent) => {
      const alvo = e.target as HTMLElement | null;
      if (!alvo?.closest || alvo.closest(`[role=grid],[aria-label="Ações para itens selecionados"],${COBERTURA}`)) return;
      setSelecao(new Set());
    };
    document.addEventListener("keydown", tecla, true);
    document.addEventListener("mousedown", clique);
    return () => { document.removeEventListener("keydown", tecla, true); document.removeEventListener("mousedown", clique); };
  }, [desktop, temSelecao]);

  const opcoesDePastas = useMemo(() => {
    const prefixo = pastaAtual ? `${pastaAtual}/` : "";
    const caminhos = new Set(conteudo?.pastas.map((pasta) => pasta.caminho));
    if (catalogoPastas?.escopo === escopoPasta) {
      for (const caminho of catalogoPastas.caminhos) {
        if (caminho.startsWith(prefixo) && caminho !== pastaAtual) caminhos.add(caminho);
      }
    }
    return [
      { caminho: pastaAtual, nome: "Pasta atual" },
      ...[...caminhos].sort((a, b) => a.localeCompare(b, "pt-BR"))
        .map((caminho) => ({ caminho, nome: caminho.slice(prefixo.length).replace(/\//g, " / ") })),
    ];
  }, [conteudo, catalogoPastas, escopoPasta, pastaAtual]);

  const itensFiltraveis = useMemo(() => desktop && modoExplorador ? linhas.map((linha) => itemParaFiltro(linha, espaco)) : [],
    [desktop, modoExplorador, linhas, espaco]);
  const temTarefas = itensFiltraveis.some((item) => item.tipo === "tarefa");
  const padraoFiltros = temTarefas ? padraoTarefas : ESTADO_VAZIO;
  const filtrosPasta = useMemo(() => ({ ...padraoFiltros, ...filtrosEscolhidos }), [padraoFiltros, filtrosEscolhidos]);
  const nFiltros = desktop && modoExplorador ? filtrosAtivos(filtrosPasta, false) : 0;

  function alterarFiltrosPasta(filtros: EstadoFiltros) {
    const { status, ...restante } = filtros;
    setFiltrosEscolhidos(status === padraoFiltros.status ? restante : filtros);
    setSelecao(new Set());
    setAncora(null);
  }

  /** O que a tela mostra: com o filtro da pasta, e na ordem escolhida (pastas sempre antes dos arquivos). */
  const visiveis = useMemo(() => {
    const termo = semAcento(filtroPasta.trim());
    // Sem filtro escolhido vale o padrão: "Todos" mostra arquivadas junto; "Pendentes" as deixa de fora.
    const semArquivadas = filtrosPasta.status !== "todos";
    const filtradas = nFiltros ? filtrar(itensFiltraveis, { ...filtrosPasta, pastas: [] }).map((item) => item.linha) : semArquivadas ? linhas.filter((l) => !(l.arquivo?.tipo && l.arquivo.status === "arquivada")) : linhas;
    const base = termo ? filtradas.filter((l) => semAcento(`${nomeExibido(l)} ${l.nome}`).includes(termo)) : filtradas;
    const por = (a: Linha, b: Linha): number => {
      const nomes = nomeExibido(a).localeCompare(nomeExibido(b), "pt-BR", { numeric: true, sensitivity: "base" }) * vista.dir;
      if (a.pasta || vista.chave === "nome") return nomes;
      // Um arquivo sem esse atributo fica depois dos arquivos que o têm nas duas direções.
      const compararOpcional = <T,>(primeiro: T | undefined, segundo: T | undefined, comparar: (a: T, b: T) => number) => {
        if (primeiro === segundo) return nomes;
        if (primeiro === undefined) return 1;
        if (segundo === undefined) return -1;
        return comparar(primeiro, segundo) * vista.dir || nomes;
      };
      switch (vista.chave) {
        case "tipo": return rotuloDe(a).localeCompare(rotuloDe(b), "pt-BR") * vista.dir || nomes;
        case "tamanho": return ((a.arquivo?.tamanho_bytes ?? 0) - (b.arquivo?.tamanho_bytes ?? 0)) * vista.dir || nomes;
        case "modificado": return (a.arquivo?.modificado_em ?? "").localeCompare(b.arquivo?.modificado_em ?? "") * vista.dir || nomes;
        case "status":
          return compararOpcional(a.arquivo?.status, b.arquivo?.status, (x, y) => x.localeCompare(y, "pt-BR"));
        case "prioridade":
          return compararOpcional(a.arquivo?.prioridade, b.arquivo?.prioridade, (x, y) => PESO_PRIORIDADE[x] - PESO_PRIORIDADE[y]);
        case "tags":
          return ((a.arquivo?.tags?.length ?? 0) - (b.arquivo?.tags?.length ?? 0)) * vista.dir || nomes;
        case "prazo":
          return compararOpcional(a.arquivo?.due_date ?? undefined, b.arquivo?.due_date ?? undefined, (x, y) => x.localeCompare(y));
        case "proprietario":
          return compararOpcional(a.arquivo?.criado_por_nome ?? undefined, b.arquivo?.criado_por_nome ?? undefined, (x, y) => x.localeCompare(y, "pt-BR"));
      }
    };
    return [...base.filter((l) => l.pasta).sort(por), ...base.filter((l) => !l.pasta).sort(por)];
  }, [linhas, filtroPasta, filtrosPasta, itensFiltraveis, nFiltros, vista.chave, vista.dir]);

  const workspace = useWorkspaceAcoesOpcional();
  /** Pasta em aba própria (clique do meio / menu), como o Explorador do Windows. */
  const abrirPastaEmAba = (caminho: string, emAba: true | "segundo-plano") => { if (workspace) abrirPastaNosArquivos({ state: workspace.lerEstado(), dispatch: workspace.dispatch }, caminho, emAba); };

  const abrir = useCallback((linha: Linha, evento?: Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">) => {
    if (linha.pasta) { setPastaAtual(linha.caminho); return; }
    const a = linha.arquivo!;
    // Abrir o único item marcado encerra a seleção (a barra some); com vários marcados ela continua.
    if (evento?.button !== 1 && selecao.size <= 1 && selecao.has(linha.caminho)) setSelecao(new Set());
    const destino = a.tipo === "nota" && a.id ? `/notas/nota/${a.id}`
      : a.tipo === "tarefa" && a.id ? `/tarefa/${a.id}`
      : `/media/ver?a=${encodeURIComponent(a.caminho)}&e=${encodeURIComponent(espaco)}`;
    abrirDocumento(destino, evento);
  }, [abrirDocumento, espaco, setPastaAtual, selecao]);

  function clicar(linha: Linha, evento: MouseEvent) {
    // Clique do meio: pasta e arquivo abrem em outra guia, em segundo plano.
    if (evento.button === 1) { if (linha.pasta) abrirPastaEmAba(linha.caminho, "segundo-plano"); else abrir(linha, evento); return; }
    if (!desktop) { abrir(linha, evento); return; }
    if (evento.shiftKey && ancora) {
      const ordem = visiveis.map((l) => l.caminho);
      const [i, j] = [ordem.indexOf(ancora), ordem.indexOf(linha.caminho)].sort((x, y) => x - y);
      if (i >= 0) { setSelecao(new Set(ordem.slice(i, j + 1))); return; }
    }
    if (evento.ctrlKey || evento.metaKey) {
      setSelecao((atual) => { const p = new Set(atual); if (p.has(linha.caminho)) p.delete(linha.caminho); else p.add(linha.caminho); return p; });
    } else {
      setSelecao(new Set([linha.caminho]));
    }
    setAncora(linha.caminho);
  }

  async function mover(itens: string[], destino: string) {
    if (destinoInvalido(itens, destino)) return;
    // Some da lista na hora (otimista); se o servidor discordar, o recarregamento corrige.
    setConteudo((c) => c && ({
      ...c,
      pastas: c.pastas.filter((p) => !itens.includes(p.caminho)),
      arquivos: c.arquivos.filter((a) => !itens.includes(a.caminho)),
    }));
    setSelecao(new Set());
    try {
      const r = await arquivos.mover({ espaco, itens, destino });
      r.movidos.forEach((m) => acompanhar(m.de, m.para));
      if (r.movidos.length) avisar(`${r.movidos.length} ${r.movidos.length === 1 ? "item movido" : "itens movidos"} para ${destino || "a raiz"}.`, "sucesso");
      if (r.falhas.length) avisar(`Não foi possível mover: ${r.falhas.map((f) => `${f.caminho.split("/").pop()} (${f.motivo})`).join("; ")}.`, "erro");
      notificar();
    } catch (e) { avisar(mensagemDeErro(e, "Não foi possível mover."), "erro"); notificar(); }
  }

  /** A pasta aberta (ou uma de cima dela) foi renomeada, movida (`para`) ou excluída (`null`): a tela segue junto. */
  function acompanhar(de: string, para: string | null) {
    setFiltrosEscolhidos((atuais) => {
      if (!atuais?.pastas?.some((pasta) => pasta === de || pasta.startsWith(`${de}/`))) return atuais;
      const pastas = atuais.pastas.flatMap((pasta) => {
        if (pasta !== de && !pasta.startsWith(`${de}/`)) return [pasta];
        if (para === null) return [];
        const destino = para + pasta.slice(de.length);
        return !pastaAtual || destino.startsWith(`${pastaAtual}/`) ? [destino] : [];
      });
      return { ...atuais, pastas: [...new Set(pastas)] };
    });
    if (pastaAtual !== de && !pastaAtual.startsWith(`${de}/`)) return;
    setPastaAtual(para === null ? pai(de) : para + pastaAtual.slice(de.length));
  }

  /** No desktop o nome vira um campo na própria linha; no celular segue o diálogo. */
  function campoDeNome(linha: Linha, centralizado = false) {
    return <NomeEmLinha linha={linha} centralizado={centralizado} onFechar={() => setRenomeando(null)} onSalvar={(novo) => renomear(linha, novo)} />;
  }
  const editandoNome = (linha: Linha) => desktop && renomeando?.caminho === linha.caminho;

  async function renomear(linha: Linha, novo: string): Promise<string | null> {
    // Otimista: a lista já mostra o nome novo; o servidor confirma depois e, se recusar, a lista volta ao que era.
    const caminhoNovo = pai(linha.caminho) ? `${pai(linha.caminho)}/${novo}` : novo;
    setRenomeando(null);
    setConteudo((c) => c && {
      ...c,
      pastas: c.pastas.map((p) => (p.caminho === linha.caminho ? { ...p, nome: novo, caminho: caminhoNovo } : p)),
      arquivos: c.arquivos.map((x) => (x.caminho === linha.caminho ? (x.tipo ? { ...x, titulo: novo } : { ...x, nome: novo, caminho: caminhoNovo }) : x)),
    });
    if (linha.pasta) acompanhar(linha.caminho, caminhoNovo);
    setSelecao(new Set([caminhoNovo]));
    try {
      const r = await arquivos.renomear({ espaco, caminho: linha.caminho, novo_nome: novo });
      if (r.caminho !== caminhoNovo) {
        if (linha.pasta) acompanhar(caminhoNovo, r.caminho);
        setSelecao(new Set([r.caminho]));
      }
    } catch (e) {
      if (linha.pasta) acompanhar(caminhoNovo, linha.caminho);
      setSelecao(new Set([linha.caminho]));
      avisar(mensagemDeErro(e, "Não foi possível renomear."), "erro");
    }
    notificar();
    return null;
  }

  async function excluir(itens: string[]) {
    // Otimista: some da lista e o diálogo fecha na hora; se o servidor recusar algo, o recarregamento traz de volta.
    setExcluindo(null);
    setConteudo((c) => c && { ...c, pastas: c.pastas.filter((p) => !itens.includes(p.caminho)), arquivos: c.arquivos.filter((a) => !itens.includes(a.caminho)) });
    setSelecao(new Set());
    itens.forEach((i) => acompanhar(i, null));
    try {
      const r = await arquivos.excluir({ espaco, itens });
      if (r.excluidos.length) avisar(`${r.excluidos.length === 1 ? `${r.excluidos[0].split("/").pop()} foi` : `${r.excluidos.length} itens foram`} para a Lixeira.`, "sucesso");
      if (r.falhas.length) avisar(`Não foi possível excluir: ${r.falhas.map((f) => f.caminho.split("/").pop()).join(", ")}.`, "erro");
    } catch (e) { avisar(mensagemDeErro(e, "Não foi possível excluir."), "erro"); }
    notificar();
  }

  async function criarPasta(nome: string): Promise<string | null> {
    if (conteudo?.pastas.some((p) => p.nome.toLowerCase() === nome.toLowerCase())) return `Já existe a pasta "${nome}" aqui.`;
    // Otimista: a pasta aparece e o campo fecha na hora; se o servidor recusar, ela some no recarregamento e um aviso explica.
    const caminhoNovo = pastaAtual ? `${pastaAtual}/${nome}` : nome;
    setCriandoPasta(false);
    setConteudo((c) => c && { ...c, pastas: [...c.pastas, { nome, caminho: caminhoNovo }].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR", { numeric: true, sensitivity: "base" })) });
    setSelecao(new Set([caminhoNovo]));
    try {
      const r = await pastasApi.criar({ nome, pasta_pai: pastaAtual || undefined, espaco });
      if (r.caminho !== caminhoNovo) setSelecao(new Set([r.caminho]));
    } catch (e) { avisar(mensagemDeErro(e, "Não foi possível criar a pasta."), "erro"); }
    notificar();
    return null;
  }

  /** Envia um por vez (cada um até 120 MB), para a pasta `destino`. */
  async function enviarArquivos(lista: File[], destino: string) {
    if (!lista.length || enviando) return;
    const grandes = lista.filter((f) => f.size > LIMITE_ENVIO);
    const validos = lista.filter((f) => f.size <= LIMITE_ENVIO);
    if (grandes.length) avisar(`Maior que 120 MB, não enviado: ${grandes.map((f) => f.name).join(", ")}.`, "erro");
    if (!validos.length) return;
    const falhas: string[] = [];
    let feitos = 0;
    setEnviando({ feitos, total: validos.length });
    for (const arquivo of validos) {
      try { await arquivos.enviar(espaco, destino, arquivo); } catch { falhas.push(arquivo.name); }
      feitos += 1;
      setEnviando({ feitos, total: validos.length });
    }
    setEnviando(null);
    const ok = validos.length - falhas.length;
    if (ok) avisar(`${ok === 1 ? "1 arquivo enviado" : `${ok} arquivos enviados`} para ${destino || "a raiz"}.`, "sucesso");
    if (falhas.length) avisar(`Não foi possível enviar: ${falhas.join(", ")}.`, "erro");
    notificar();
  }

  /** Arrastados do computador: texto pergunta se é nota ou tarefa; o resto entra como arquivo. */
  async function soltarDeFora(lista: File[], destino: string) {
    const grandes = lista.filter((f) => f.size > LIMITE_ENVIO);
    if (grandes.length) avisar(`Maior que 120 MB, não enviado: ${grandes.map((f) => f.name).join(", ")}.`, "erro");
    await receber(lista.filter((f) => f.size <= LIMITE_ENVIO), { pasta: destino, espaco });
  }

  /** F2 renomeia o selecionado; Delete manda a seleção para a Lixeira; Backspace sobe uma pasta; Ctrl+A marca tudo. */
  function teclaNaLista(e: KeyboardEvent) {
    if (!desktop || renomeando || excluindo || (e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "F2" && selecao.size === 1) {
      const linha = linhas.find((l) => selecao.has(l.caminho));
      if (linha) { e.preventDefault(); setRenomeando(linha); }
    } else if (e.key === "Delete" && selecao.size) {
      e.preventDefault();
      setExcluindo([...selecao]);
    } else if (e.key === "Backspace" && pastaAtual) {
      e.preventDefault();
      setPastaAtual(pai(pastaAtual));
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelecao(new Set(visiveis.map((l) => l.caminho)));
    } else if (e.key === "Escape" && selecao.size) {
      setSelecao(new Set());
    }
  }

  /** Seleção por retângulo: arrastar no espaço vazio marca tudo o que o retângulo toca (Ctrl/Shift somam à seleção atual). */
  function iniciarRetangulo(e: MouseEvent<HTMLDivElement>) {
    const caixa = e.currentTarget;
    if (!desktop || e.button !== 0 || (e.target as HTMLElement).closest("[role=row],button,a,input") || e.nativeEvent.offsetX >= caixa.clientWidth) return;
    e.preventDefault();
    caixa.focus();
    const [x0, y0] = [e.clientX, e.clientY];
    // O ponto de partida vale no conteúdo (não na tela): a lista pode rolar durante o arrasto.
    const inicioConteudo = { x: x0 - caixa.getBoundingClientRect().left + caixa.scrollLeft, y: y0 - caixa.getBoundingClientRect().top + caixa.scrollTop };
    const base = e.ctrlKey || e.metaKey || e.shiftKey ? new Set(selecao) : new Set<string>();
    let moveu = false;
    let ponteiro = { clientX: x0, clientY: y0 };
    let quadro = 0;
    const atualizar = () => {
      const a = caixa.getBoundingClientRect();
      const ix = inicioConteudo.x + a.left - caixa.scrollLeft;
      const iy = inicioConteudo.y + a.top - caixa.scrollTop;
      const cx = (v: number) => Math.min(Math.max(v, a.left), a.right);
      const cy = (v: number) => Math.min(Math.max(v, a.top), a.bottom);
      const [l, r] = [Math.min(cx(ix), cx(ponteiro.clientX)), Math.max(cx(ix), cx(ponteiro.clientX))];
      const [t, b] = [Math.min(cy(iy), cy(ponteiro.clientY)), Math.max(cy(iy), cy(ponteiro.clientY))];
      setRetangulo({ l, t, w: r - l, h: b - t });
      const novos = new Set(base);
      caixa.querySelectorAll<HTMLElement>("[role=row][data-caminho]").forEach((el) => {
        const q = el.getBoundingClientRect();
        if (q.left < r && q.right > l && q.top < b && q.bottom > t) novos.add(el.dataset.caminho!);
      });
      setSelecao(novos);
    };
    // Perto da borda de cima ou de baixo (ou fora dela), a lista rola sozinha: mais rápido quanto mais longe.
    const rolar = () => {
      if (moveu) {
        const a = caixa.getBoundingClientRect();
        const ZONA = 36;
        const dy = ponteiro.clientY < a.top + ZONA ? -(a.top + ZONA - ponteiro.clientY) : ponteiro.clientY > a.bottom - ZONA ? ponteiro.clientY - (a.bottom - ZONA) : 0;
        if (dy) { caixa.scrollTop += Math.max(-28, Math.min(28, dy / 2)); atualizar(); }
      }
      quadro = requestAnimationFrame(rolar);
    };
    quadro = requestAnimationFrame(rolar);
    const aoMover = (ev: { clientX: number; clientY: number }) => {
      ponteiro = ev;
      if (!moveu && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moveu = true;
      atualizar();
    };
    const aoSoltar = () => {
      cancelAnimationFrame(quadro);
      window.removeEventListener("mousemove", aoMover);
      window.removeEventListener("mouseup", aoSoltar);
      setRetangulo(null);
      if (moveu) { ignorarClique.current = true; window.setTimeout(() => { ignorarClique.current = false; }, 0); }
      else if (!base.size) setSelecao(new Set());
    };
    window.addEventListener("mousemove", aoMover);
    window.addEventListener("mouseup", aoSoltar);
  }

  /** Itens de uma ação: com a linha dentro da seleção, vale a seleção inteira (como ao arrastar). */
  const alvosDe = (linha: Linha) => (selecao.has(linha.caminho) && selecao.size > 1 ? [...selecao] : [linha.caminho]);

  function acoes(linha: Linha) {
    return (
      <span data-sem-arraste="" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} className="flex justify-end">
        <button type="button" aria-label={`Ações de ${nomeExibido(linha)}`} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (!selecao.has(linha.caminho)) { setSelecao(new Set([linha.caminho])); setAncora(linha.caminho); } setMenuCtx({ x: r.right, y: r.bottom + 4, linha }); }}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-3 hover:text-text-primary"><MoreHorizontal size={16} /></button>
      </span>
    );
  }

  /** Botão direito numa linha (ou card): o mesmo menu da sidebar. */
  function abrirMenuCtx(linha: Linha, e: MouseEvent, selecionar = true) {
    if (!desktop) return;
    e.preventDefault();
    if (selecionar && !selecao.has(linha.caminho)) { setSelecao(new Set([linha.caminho])); setAncora(linha.caminho); }
    setMenuCtx({ x: e.clientX, y: e.clientY, linha });
  }

  function abrirMarcadosEmGuias() { linhas.filter((l) => !l.pasta && selecao.has(l.caminho)).forEach((l) => abrir(l, { ctrlKey: false, metaKey: false, button: 1 })); }

  /** As mesmas ações da barra flutuante, para o botão direito. As que pedem escolha (tags, prazo) abrem o painel da barra. */
  function acoesDeDocumento(): ItemMenuExplorador[] {
    const itens: ItemMenuExplorador[] = [];
    if (emLote.tarefasSel.length) {
      itens.push(
        { rotulo: emLote.todasConcluidas ? "Reabrir tarefa" : "Concluir tarefa", icone: emLote.todasConcluidas ? RotateCcw : Check, acao: () => void emLote.concluirOuReabrir() },
        { rotulo: "Prioridade alta", icone: Flag, acao: () => void emLote.prioridade("alta") },
        { rotulo: "Prioridade média", icone: Flag, acao: () => void emLote.prioridade("media") },
        { rotulo: "Prioridade baixa", icone: Flag, acao: () => void emLote.prioridade("baixa") },
        { rotulo: "Prazo…", icone: CalendarDays, acao: () => setPainelBarra("prazo") },
      );
    }
    if (emLote.documentos.length) itens.push(emLote.todasArquivadas
      ? { rotulo: "Desarquivar", icone: ArchiveRestore, acao: () => void emLote.desarquivar() }
      : { rotulo: "Arquivar", icone: Archive, acao: () => void emLote.arquivar() });
    if (emLote.notasSel.length) itens.push({ rotulo: "Marcar como revisada", icone: CheckCheck, acao: () => void emLote.revisar() });
    if (emLote.documentos.length) itens.push({ rotulo: "Tags…", icone: Tag, acao: () => setPainelBarra("tags") }, { rotulo: "Equipe…", icone: Users, acao: () => setPainelBarra("equipe") });
    if (emLote.documentos.length) itens.push({ rotulo: "Exportar PDF", icone: FileDown, acao: () => void emLote.exportarPdf() });
    if (arquivosMarcados.length) itens.push({ rotulo: arquivosMarcados.length > 1 ? "Baixar (.zip)" : "Baixar", icone: Download, acao: () => void emLote.baixar() });
    return itens;
  }

  function itensDoMenuCtx(linha: Linha): ItemMenuExplorador[] {
    const lote = alvosDe(linha);
    if (lote.length > 1) {
      const comArquivos = lote.some((cam) => linhas.find((l) => l.caminho === cam && !l.pasta));
      return [
        ...(comArquivos ? [{ rotulo: "Abrir em guias", icone: ExternalLink, acao: abrirMarcadosEmGuias } as ItemMenuExplorador] : []),
        ...acoesDeDocumento(),
        { rotulo: `Mover ${lote.length} itens para…`, icone: FolderInput, acao: () => setMovendo(lote) },
        { rotulo: `Excluir ${lote.length} itens`, icone: Trash2, perigo: true, acao: () => setExcluindo(lote) },
      ];
    }
    const doc = (linha.pasta ? [] : acoesDeDocumento()) as ItemMenuExplorador[];
    /** Cadeado: só no espaço pessoal, e um nível só (não dá para trancar dentro de pasta já trancada). */
    function acoesDeCadeado(l: Linha): ItemMenuExplorador[] {
      if (!l.pasta || espaco !== "pessoal") return [];
      const cobre = trancaQueCobre(estadoSeguro, l.caminho);
      if (!cobre) return [{ rotulo: "Trancar com senha…", icone: Lock, acao: () => setTrancando(l.caminho) }];
      if (cobre.pasta !== l.caminho) return [];
      return [
        ...(cobre.aberta ? [{ rotulo: "Trancar agora", icone: Lock, acao: () => { seguro.trancar(cobre.propria ? cobre.pasta : undefined).then(publicarEstadoSeguro).catch((e) => avisar(mensagemDeErro(e, "Não foi possível trancar."), "erro")); } } as ItemMenuExplorador] : []),
        { rotulo: "Tirar o cadeado", icone: LockOpen, acao: () => { seguro.tirarCadeado(cobre.pasta).then((e) => { publicarEstadoSeguro(e); avisar("Cadeado removido.", "sucesso"); }).catch((e) => avisar(mensagemDeErro(e, "Destranque a pasta antes de tirar o cadeado."), "erro")); } },
      ];
    }
    return [
      { rotulo: linha.pasta ? "Abrir pasta" : "Abrir", icone: linha.pasta ? FolderOpen : Pencil, acao: () => abrir(linha) },
      ...(linha.pasta
        ? [{ rotulo: "Abrir em nova aba", icone: ExternalLink, acao: () => abrirPastaEmAba(linha.caminho, true) },
           { rotulo: "Abrir em segundo plano", icone: ExternalLink, acao: () => abrirPastaEmAba(linha.caminho, "segundo-plano") }]
        : [{ rotulo: "Abrir em segundo plano", icone: ExternalLink, acao: () => abrir(linha, { ctrlKey: false, metaKey: false, button: 1 }) }]),
      ...doc,
      { rotulo: "Renomear", icone: Pencil, acao: () => setRenomeando(linha) },
      ...(linha.pasta && linha.info ? [{ rotulo: "Editar", icone: SlidersHorizontal, acao: () => setPastaEmEdicao(linha.info!) }] : []),
      ...acoesDeCadeado(linha),
      { rotulo: "Mover para…", icone: FolderInput, acao: () => setMovendo([linha.caminho]) },
      { rotulo: "Excluir", icone: Trash2, perigo: true, acao: () => setExcluindo([linha.caminho]) },
    ];
  }

  /** Arrasta com o ponteiro (mouse ou toque): um item marcado leva todos os marcados; um fora da seleção leva só ele. */
  function arrastar(evento: PointerReact, linha: Linha) {
    if (!desktop) return;
    aoPressionarItem(evento, {
      preparar: () => {
        const itens = selecao.has(linha.caminho) ? [...selecao] : [linha.caminho];
        if (!selecao.has(linha.caminho)) setSelecao(new Set([linha.caminho]));
        return { itens, rotulo: itens.length > 1 ? `${itens.length} itens` : nomeExibido(linha), tipo: linha.pasta ? "pasta" : linha.arquivo?.tipo ?? "arquivo" };
      },
      aoPairar: setAlvo,
      aoSoltar: (destino, itens) => { void mover(itens, destino); },
      aoTerminar: () => setAlvo(null),
    });
  }

  /** Propriedades de um lugar onde dá para soltar itens (pasta da lista, nó da árvore, trecho do caminho). */
  function soltarEm(destino: string) {
    if (!desktop) return {};
    return {
      // Arrastar itens daqui usa o ponteiro (`data-soltar`); o arrastar nativo ficou só para arquivos vindos do computador.
      "data-soltar": destino,
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        // A pasta mais de dentro decide (a lista inteira também aceita, como a pasta aberta).
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        setAlvo(destino);
      },
      onDragLeave: () => setAlvo((atual) => (atual === destino ? null : atual)),
      onDrop: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        setAlvo(null);
        if (e.dataTransfer.files?.length) void soltarDeFora([...e.dataTransfer.files], destino);
      },
    };
  }

  const realce = (destino: string) => (alvo === destino ? "bg-steel-700/30 ring-1 ring-steel-400" : "");
  const trechos = pastaAtual ? pastaAtual.split("/") : [];

  const alternar = (caminho: string) => setAbertas((a) => { const p = new Set(a); if (p.has(caminho)) p.delete(caminho); else p.add(caminho); return p; });

  /** Nó de pasta da árvore lateral: a seta expande, o nome abre a pasta à direita. */
  function noPasta(p: PastaExplorador, nivel: number) {
    const aberta = abertas.has(p.caminho);
    const conteudoDela = cache[p.caminho];
    const vazia = conteudoDela && !conteudoDela.pastas.length && !conteudoDela.arquivos.length;
    return (
      <li key={p.caminho} role="treeitem" aria-expanded={aberta} aria-selected={pastaAtual === p.caminho}>
        <div
          onPointerDown={(e) => arrastar(e, { caminho: p.caminho, nome: p.nome, pasta: true })}
          className={`group flex h-7 items-center rounded-md pr-1.5 text-[13px] ${pastaAtual === p.caminho ? "bg-surface-3 text-text-primary" : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"} ${realce(p.caminho)}`}
          style={{ paddingLeft: 2 + nivel * 12 }}
          {...soltarEm(p.caminho)}
        >
          <button type="button" tabIndex={-1} aria-label={aberta ? `Recolher ${p.nome}` : `Expandir ${p.nome}`} onClick={() => alternar(p.caminho)} className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted ${vazia ? "invisible" : ""}`}>
            {aberta ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <button type="button" onClick={() => { setPastaAtual(p.caminho); if (!aberta) alternar(p.caminho); }} onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); abrirPastaEmAba(p.caminho, "segundo-plano"); } }} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <IconePasta pasta={p} aberta={aberta} size={14} />
            <span className="truncate">{p.nome}</span>
          </button>
        </div>
        {aberta && <ul role="group">{filhosNaArvore(p.caminho, nivel + 1)}</ul>}
      </li>
    );
  }

  /** Nó de arquivo: nota e tarefa aparecem pelo título; um clique seleciona na lista, dois abrem. */
  function noArquivo(a: ArquivoExplorador, nivel: number) {
    const linha: Linha = { caminho: a.caminho, nome: a.nome, pasta: false, arquivo: a };
    const selecionado = selecao.has(a.caminho) && pai(a.caminho) === pastaAtual;
    return (
      <li key={a.caminho} role="treeitem" aria-selected={selecionado}>
        <button
          type="button"
          onPointerDown={(e) => arrastar(e, linha)}
          onClick={() => { setPastaAtual(pai(a.caminho)); setSelecao(new Set([a.caminho])); setAncora(a.caminho); }}
          onDoubleClick={(e) => abrir(linha, e)}
          title={a.nome}
          className={`flex h-7 w-full items-center gap-1.5 rounded-md pr-1.5 text-left text-[13px] ${selecionado ? "bg-steel-700/25 text-text-primary" : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"}`}
          style={{ paddingLeft: 2 + nivel * 12 + 20 }}
        >
          <IconeArquivo a={a} personalizados={iconesExtensao} size={14} className={a.fora_do_padrao ? "text-error" : a.tipo === "tarefa" ? "text-cyan" : a.tipo === "nota" ? "text-steel-300" : "text-text-muted"} />
          <span className={`truncate ${a.fora_do_padrao ? "text-error" : ""}`}>{a.titulo ?? a.nome}</span>
        </button>
      </li>
    );
  }

  function filhosNaArvore(caminho: string, nivel: number) {
    const c = cache[caminho];
    if (!c) return <li className="h-7 text-[12px] text-text-muted" style={{ paddingLeft: 2 + nivel * 12 + 20 }}>Carregando…</li>;
    if (!c.pastas.length && !c.arquivos.length) return <li className="h-7 text-[12px] italic text-text-muted" style={{ paddingLeft: 2 + nivel * 12 + 20 }}>vazia</li>;
    return <>{c.pastas.map((p) => noPasta(p, nivel))}{c.arquivos.map((a) => noArquivo(a, nivel))}</>;
  }

  // Filtro da árvore: procura no que já foi carregado (pastas abertas), sem acento e sem caixa.
  const achados = useMemo(() => {
    const termo = semAcento(filtro.trim());
    if (!termo) return null;
    const vistos = new Map<string, ArquivoExplorador>();
    for (const c of Object.values(cache)) for (const a of c.arquivos) if (semAcento(`${a.titulo ?? ""} ${a.nome}`).includes(termo)) vistos.set(a.caminho, a);
    return [...vistos.values()].sort((x, y) => x.nome.localeCompare(y.nome, "pt-BR"));
  }, [filtro, cache]);

  const quantasPastas = visiveis.filter((l) => l.pasta).length;
  const quantosArquivos = visiveis.length - quantasPastas;
  const soArquivos = visiveis.filter((l) => l.arquivo);
  const quantasNotas = soArquivos.filter((l) => l.arquivo!.tipo === "nota").length;
  const quantasTarefas = soArquivos.filter((l) => l.arquivo!.tipo === "tarefa").length;
  const quantasMidias = soArquivos.filter((l) => !l.arquivo!.tipo && ["imagem", "audio", "video"].includes(l.arquivo!.categoria)).length;
  // Nota, tarefa e mídia contam à parte: "arquivos" são os demais (PDF, planilhas, texto…), sem somar duas vezes.
  const outrosArquivos = quantosArquivos - quantasNotas - quantasTarefas - quantasMidias;
  const espacoUsado = soArquivos.reduce((t, l) => t + l.arquivo!.tamanho_bytes, 0);
  const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
  const tamanhoSelecionado = visiveis.filter((l) => selecao.has(l.caminho)).reduce((t, l) => t + (l.arquivo?.tamanho_bytes ?? 0), 0);

  /** Itens da janela de mover, com tipo e id (só nota e tarefa trocam de espaço). */
  const detalhesParaMover = (caminhos: string[]): ItemParaMover[] => caminhos.map((caminho) => {
    const l = linhas.find((x) => x.caminho === caminho);
    if (!l) return { caminho, rotulo: caminho.split("/").pop() ?? caminho, tipo: pastaAtual === caminho || pastaAtual.startsWith(`${caminho}/`) ? "pasta" as const : "arquivo" as const };
    return { caminho, rotulo: nomeExibido(l), tipo: l.pasta ? "pasta" as const : l.arquivo?.tipo ?? "arquivo" as const, id: l.arquivo?.id };
  });

  const corDoIcone = (l: Linha) => l.arquivo?.fora_do_padrao ? "text-error" : l.arquivo?.tipo === "tarefa" ? "text-cyan" : l.arquivo?.tipo === "nota" ? "text-steel-300" : "text-text-secondary";
  const concluida = (l: Linha) => l.arquivo?.tipo === "tarefa" && l.arquivo.status === "concluida";
  /** Concluída: riscada (e verde, se a preferência pedir). Arquivada: itálico, sem riscar. */
  const estiloDoNome = (l: Linha) => concluida(l) ? (concluidaVerde ? "line-through !text-success/80" : "line-through opacity-50") : arquivada(l) ? "italic !text-text-muted" /* = CLASSE_TITULO_ARQUIVADO, com ! para vencer a cor do tipo */ : "";
  const arquivada = (l: Linha) => !!l.arquivo?.tipo && l.arquivo.status === "arquivada";

  /** Concluir/reabrir pelo checkbox da linha. Otimista: marca na hora e o servidor confirma depois (se recusar, a lista volta). */
  async function alternarTarefa(l: Linha) {
    const a = l.arquivo;
    if (!a?.id || a.tipo !== "tarefa") return;
    const novo = a.status === "concluida" ? "pendente" : "concluida";
    setConteudo((c) => c && { ...c, arquivos: c.arquivos.map((x) => (x.caminho === l.caminho ? { ...x, status: novo } : x)) });
    try { await tarefas.atualizarStatus(a.id, novo); }
    catch (e) { avisar(mensagemDeErro(e, "Não foi possível atualizar a tarefa."), "erro"); }
    notificar();
  }

  /** Mesma cor que o ícone da tarefa tem na lista (prioridade, se ligada no modo explorador; senão o ciano padrão). */
  function corDaTarefa(l: Linha): string {
    const a = l.arquivo;
    if (a?.fora_do_padrao) return "rgb(var(--ecos-error-rgb))";
    if (desktop && modoExplorador && colorirPrioridade && a?.prioridade) {
      return { alta: "rgb(var(--ecos-error-rgb))", media: "rgb(var(--ecos-warning-rgb))", baixa: "rgb(var(--ecos-cyan-rgb))" }[a.prioridade];
    }
    return "rgb(var(--ecos-cyan-rgb))";
  }

  /** Ícone da tarefa: ao passar o mouse sobre ele, vira o checkbox (e volta ao sair), com uma troca animada.
   * Os dois ocupam o mesmo espaço, então nada se mexe na linha. */
  function marcadorDaLinha(l: Linha) {
    const icone = iconeDaLinha(l, 18);
    // Arquivada não se conclui pela lista: fica só o ícone.
    if (!(desktop && checkboxTarefa && l.arquivo?.tipo === "tarefa" && l.arquivo.id) || arquivada(l)) return icone;
    const feita = concluida(l);
    return (
      <span data-sem-arraste="" style={{ color: corDaTarefa(l) }} className="group/marc relative flex h-[18px] w-[18px] shrink-0 items-center justify-center"
        onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <span aria-hidden className="absolute inset-0 flex items-center justify-center transition-opacity duration-150 ease-out motion-reduce:transition-none group-hover/marc:opacity-0 group-focus-within/marc:opacity-0">{icone}</span>
        <button type="button" role="checkbox" aria-checked={feita} aria-label={feita ? "Reabrir tarefa" : "Concluir tarefa"}
          onClick={(e) => {
            e.stopPropagation();
            // Clique de mouse não deve deixar o foco preso na caixa (ela voltaria a ser ícone só ao clicar fora); pelo teclado (detail 0) o foco fica.
            if (e.detail > 0) e.currentTarget.blur();
            void alternarTarefa(l);
          }}
          className={`absolute inset-0 flex items-center justify-center rounded-full border-[1.5px] border-current opacity-0 outline-none transition-[opacity,background-color,box-shadow] duration-150 ease-out motion-reduce:transition-none group-hover/marc:opacity-100 group-focus-within/marc:opacity-100 focus-visible:ring-2 focus-visible:ring-current ${feita ? "bg-current" : "bg-transparent hover:bg-[color-mix(in_srgb,currentColor_15%,transparent)]"}`}>
          {/* O risco do "ok" se desenha ao marcar (e some ao desmarcar). */}
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
            className={`stroke-base [stroke-dasharray:14] transition-[stroke-dashoffset] duration-200 ease-out motion-reduce:transition-none ${feita ? "[stroke-dashoffset:0]" : "[stroke-dashoffset:14] group-hover/marc:opacity-0"}`}>
            <path d="M3.6 8.6l2.9 2.9 6-6.6" />
          </svg>
        </button>
      </span>
    );
  }

  /** Conteúdo de uma coluna opcional da lista. */
  function celulaDaColuna(id: string, l: Linha, vermelho?: boolean) {
    const a = l.arquivo;
    switch (id) {
      case "tipo":
        return <span role="gridcell" className={`flex min-w-0 items-center gap-1.5 text-xs ${vermelho ? "text-error" : "text-text-muted"}`}>
          <span className="truncate">{vermelho ? "fora do padrão" : rotuloDe(l)}</span>
          {/* A extensão sempre aparece: nota e tarefa são .md, e os demais mostram o formato real. */}
          {a && !vermelho && extensaoDe(a) && <span className="shrink-0 font-mono-value text-[11px] text-text-muted/70">.{extensaoDe(a)}</span>}
        </span>;
      case "tamanho": return <span role="gridcell" className="text-right text-xs tabular-nums text-text-muted">{a ? tamanho(a.tamanho_bytes) : ""}</span>;
      case "modificado": return <span role="gridcell" className="text-xs tabular-nums text-text-muted">{quando(a?.modificado_em ?? null)}</span>;
      case "status": {
        if (!a?.tipo || (a.tipo === "nota" && a.status !== "arquivada")) return <span role="gridcell" />;
        const st = a.status ?? "pendente";
        const cor = st === "concluida" ? "bg-success text-success bg-success/10" : st === "arquivada" ? "bg-text-muted text-text-muted bg-text-muted/10" : "bg-cyan text-cyan bg-cyan/10";
        return <span role="gridcell" className="flex min-w-0">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${cor.split(" ")[1]} ${cor.split(" ")[2]}`}>
            {st === "arquivada" ? <Archive size={11} aria-hidden className="text-text-muted" /> : <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${cor.split(" ")[0]}`} />}
            <span className="text-text-secondary">{ROTULO_STATUS[st]}</span>
          </span>
        </span>;
      }
      case "prioridade": {
        if (a?.tipo !== "tarefa" || !a.prioridade) return <span role="gridcell" />;
        const cor = { alta: "text-error", media: "text-warning", baixa: "text-cyan" }[a.prioridade];
        return <span role="gridcell" className={`flex min-w-0 items-center gap-1.5 text-xs font-medium ${cor}`}>
          <Flag size={12} strokeWidth={2.2} className="shrink-0" fill={a.prioridade === "alta" ? "currentColor" : "none"} aria-hidden />
          <span className="truncate">{ROTULO_PRIORIDADE[a.prioridade]}</span>
        </span>;
      }
      case "prazo": {
        const iso = a?.due_date?.slice(0, 10);
        if (!iso) return <span role="gridcell" />;
        const hoje = new Date().toLocaleDateString("sv-SE");
        const aberta = a?.tipo === "tarefa" && a.status !== "concluida" && a.status !== "arquivada";
        const estado = aberta && iso < hoje ? "atrasado" : aberta && iso === hoje ? "hoje" : "normal";
        const cor = estado === "atrasado" ? "text-error" : estado === "hoje" ? "text-warning" : "text-text-muted";
        return <span role="gridcell" className={`flex min-w-0 items-center gap-1.5 text-xs tabular-nums ${cor}`} title={estado === "atrasado" ? "Prazo vencido" : estado === "hoje" ? "Vence hoje" : undefined}>
          <CalendarDays size={12} strokeWidth={2} className="shrink-0" aria-hidden />
          <span className="truncate">{dia(a?.due_date)}</span>
        </span>;
      }
      case "tags": {
        const lista = a?.tags ?? l.info?.tags ?? [];
        if (!lista.length) return <span role="gridcell" />;
        return <span role="gridcell" className="flex min-w-0 items-center gap-1 overflow-hidden" title={lista.map((t) => `#${t}`).join(" ")}>
          {lista.slice(0, 2).map((t) => <span key={t} className="min-w-0 max-w-[88px] truncate rounded-md border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-text-secondary">#{t}</span>)}
          {lista.length > 2 && <span className="shrink-0 rounded-md px-1 text-[11px] font-medium text-text-muted">+{lista.length - 2}</span>}
        </span>;
      }
      case "proprietario": {
        const nome = a?.criado_por_nome;
        if (!nome) return <span role="gridcell" />;
        const iniciais = nome.trim().slice(0, 2).toUpperCase();
        return <span role="gridcell" className="flex min-w-0 items-center gap-2 text-xs text-text-secondary">
          <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-steel-500/25 text-[9px] font-semibold text-steel-200">{iniciais}</span>
          <span className="truncate">{nome}</span>
        </span>;
      }
      default: return <span role="gridcell" />;
    }
  }

  function iconeDaLinha(l: Linha, tamanhoIcone: number) {
    return l.pasta
      ? <span className="relative block shrink-0" style={{ width: tamanhoIcone, height: tamanhoIcone }}><span className="absolute left-0 top-0 origin-top-left" style={{ transform: `scale(${tamanhoIcone / 16})` }}><IlustracaoPasta pasta={{ ...l.info!, contagem_itens: 0 }} tom="rgb(var(--ecos-steel-400-rgb))" discreta /></span></span>
      : <IconeArquivo a={l.arquivo!} personalizados={iconesExtensao} size={tamanhoIcone} className={corDoIcone(l)}
          colorirPrioridade={desktop && modoExplorador && colorirPrioridade} />;
  }

  function Seta({ chave }: { chave: ChaveOrdem }) {
    if (vista.chave !== chave) return null;
    return vista.dir === 1 ? <ArrowUp size={12} className="shrink-0" /> : <ArrowDown size={12} className="shrink-0" />;
  }
  function ordenarPor(chave: ChaveOrdem) {
    alterarVista(vista.chave === chave ? { dir: vista.dir === 1 ? -1 : 1 } : { chave, dir: 1 });
  }
  const cabecalho = (chave: ChaveOrdem, texto: string, classe = "") => (
    <button type="button" role="columnheader" onClick={() => ordenarPor(chave)} aria-sort={vista.chave === chave ? (vista.dir === 1 ? "ascending" : "descending") : "none"}
      className={`flex items-center gap-1 rounded text-left text-xs font-medium hover:text-text-primary ${vista.chave === chave ? "text-text-primary" : "text-text-muted"} ${classe}`}>{texto}<Seta chave={chave} /></button>
  );

  const linhaDaPasta = (caminho: string): Linha => { const nome = caminho.split("/").pop() ?? caminho; return { caminho, nome, pasta: true, info: { nome, caminho } }; };

  const normalizarCaminho = (t: string) => {
    const partes = t.replace(/\\/g, "/").split("/").map((x) => x.trim()).filter(Boolean);
    if (partes[0] && semAcento(partes[0]) === "raiz") partes.shift();
    return partes.join("/");
  };
  const sugestoes = useMemo(() => {
    if (!editandoCaminho || !comSugestoes) return [];
    const termo = semAcento(normalizarCaminho(textoCaminho));
    const base = termo ? todasPastas.filter((c) => semAcento(c).includes(termo)) : todasPastas;
    return [...base].sort((a, b) => Number(semAcento(b).startsWith(termo)) - Number(semAcento(a).startsWith(termo)) || a.length - b.length).slice(0, 8);
  }, [editandoCaminho, comSugestoes, textoCaminho, todasPastas]);

  function iniciarEdicao() {
    setTextoCaminho(pastaAtual);
    setSugIdx(-1);
    setErroCaminho(null);
    setEditandoCaminho(true);
    pastasApi.listar({ recursivo: true, espaco }).then((r) => setTodasPastas(r.subpastas.map((p) => p.caminho).sort((a, b) => a.localeCompare(b, "pt-BR")))).catch(() => undefined);
  }
  function irPara(destino: string) {
    setEditandoCaminho(false);
    if (destino !== pastaAtual) setPastaAtual(destino);
  }
  function confirmarCaminho() {
    if (sugIdx >= 0 && sugestoes[sugIdx]) { irPara(sugestoes[sugIdx]); return; }
    const alvoTexto = normalizarCaminho(textoCaminho);
    if (!alvoTexto) { irPara(""); return; }
    const achada = todasPastas.find((c) => semAcento(c) === semAcento(alvoTexto));
    if (achada) irPara(achada); else setErroCaminho("Não existe essa pasta.");
  }

  const barraCaminho = (
    <nav aria-label="Caminho" className="relative flex min-h-9 min-w-0 flex-1 items-center gap-1 rounded-xl border border-border bg-surface-1 px-1.5 focus-within:border-steel-400">
      <button type="button" onClick={() => setPastaAtual(pai(pastaAtual))} disabled={!pastaAtual} aria-label="Subir uma pasta" title="Subir uma pasta (Backspace)"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-2 hover:text-text-primary disabled:opacity-30 disabled:hover:bg-transparent"><ArrowUp size={15} /></button>
      <span className="h-4 w-px shrink-0 bg-border" />
      {editandoCaminho ? (
        <>
          <input
            autoFocus
            value={textoCaminho}
            aria-label="Caminho da pasta"
            placeholder="Digite o caminho da pasta…"
            onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
            onChange={(e) => { setTextoCaminho(e.target.value); setSugIdx(-1); setErroCaminho(null); }}
            onBlur={() => setEditandoCaminho(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); confirmarCaminho(); }
              else if (e.key === "Escape") { e.preventDefault(); setEditandoCaminho(false); }
              else if (e.key === "ArrowDown") { e.preventDefault(); setSugIdx((i) => Math.min(i + 1, sugestoes.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSugIdx((i) => Math.max(i - 1, -1)); }
              else if (e.key === "Tab" && sugestoes.length) { e.preventDefault(); setTextoCaminho(sugestoes[Math.max(sugIdx, 0)]); setSugIdx(-1); }
            }}
            className="min-w-0 flex-1 bg-transparent px-1 text-sm text-text-primary outline-none ring-0 placeholder:text-text-muted" style={{ outline: "none", boxShadow: "none" }}
          />
          {(sugestoes.length > 0 || erroCaminho) && (
            <div className="ecos-sugestoes absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-xl border border-border bg-surface-1 py-1 shadow-nav" onMouseDown={(e) => e.preventDefault()}>
              {erroCaminho && <p role="alert" className="px-3 py-1.5 text-xs text-error">{erroCaminho}</p>}
              <ul role="listbox" aria-label="Pastas">
                {sugestoes.map((c, i) => (
                  <li key={c} role="option" aria-selected={i === sugIdx}>
                    <button type="button" onClick={() => irPara(c)} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${i === sugIdx ? "bg-surface-3 text-text-primary" : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"}`}>
                      <FolderOpen size={14} className="shrink-0 text-text-muted" /><span className="truncate">{c.split("/").join("  ›  ")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : desktop && arvoreLateral ? (
        /* A árvore do menu lateral já mostra onde a pasta está: aqui fica só o nome dela (clique para digitar o caminho). */
        <div className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch">
          <FolderOpen size={14} aria-hidden className="shrink-0 text-steel-300" />
          <button type="button" onClick={iniciarEdicao} title={pastaAtual ? `${pastaAtual} — clique para digitar o caminho` : "Clique para digitar o caminho"} className="min-w-0 truncate rounded-md px-1 py-0.5 text-left text-sm font-medium text-text-primary hover:bg-surface-2">{pastaAtual ? trechos[trechos.length - 1] : "Raiz"}</button>
          <span aria-hidden onClick={iniciarEdicao} className="min-w-6 flex-1 cursor-text self-stretch" />
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-x-auto no-scrollbar">
          <button type="button" onClick={() => setPastaAtual("")} className={`shrink-0 rounded-md px-1.5 py-0.5 text-sm ${trechos.length ? "text-text-secondary hover:bg-surface-2 hover:text-text-primary" : "font-medium text-text-primary"} ${realce("")}`} {...soltarEm("")}>Raiz</button>
          {trechos.map((t, i) => {
            const caminho = trechos.slice(0, i + 1).join("/");
            return <span key={caminho} className="flex shrink-0 items-center gap-0.5"><ChevronRight size={13} className="text-text-muted" /><button type="button" onClick={() => setPastaAtual(caminho)} onContextMenu={(e) => abrirMenuCtx(linhaDaPasta(caminho), e, false)} className={`max-w-48 truncate rounded-md px-1.5 py-0.5 text-sm ${i === trechos.length - 1 ? "font-medium text-text-primary" : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"} ${realce(caminho)}`} {...soltarEm(caminho)}>{t}</button></span>;
          })}
          <span aria-hidden title="Clique para digitar o caminho" onClick={iniciarEdicao} className="min-w-6 flex-1 cursor-text self-stretch" />
        </div>
      )}
    </nav>
  );
  const grupoBarra = "flex shrink-0 items-center rounded-xl border border-border bg-surface-1 p-0.5";
  const botaoCompacto = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-surface-2 hover:text-text-primary";

  return (
    <div className={`px-4 ${desktop ? "pb-2" : "pt-1 pb-nav-safe"}`}>
      {desktop ? (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {barraCaminho}
          {!comArvore && (
            <label className="flex h-9 w-52 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-surface-1 px-2.5 text-text-muted focus-within:border-steel-400 focus-within:ring-2 focus-within:ring-steel-400/25">
              <Search size={14} className="shrink-0" />
              <input value={filtroPasta} onChange={(e) => setFiltroPasta(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFiltroPasta("")} placeholder="Filtrar nesta pasta…" aria-label="Filtrar nesta pasta" className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary placeholder:text-text-muted focus-visible:outline-none" />
              {filtroPasta && <button type="button" aria-label="Limpar filtro" onClick={() => setFiltroPasta("")} className="text-text-muted hover:text-text-primary"><X size={13} /></button>}
            </label>
          )}
          {!comArvore && <FiltrosExplorador key={escopoPasta} estado={filtrosPasta} onChange={alterarFiltrosPasta}
            itens={itensFiltraveis} pastas={opcoesDePastas} visiveis={visiveis.length} nFiltros={nFiltros} />}
          <div role="group" aria-label="Ordenação" className={comArvore ? "flex shrink-0 items-center gap-2" : grupoBarra}>
            <MenuSuspenso
              valor={vista.chave}
              ariaLabel="Ordenar por"
              alinhar="centro"
              fixo
              opcoes={ORDENS}
              onChange={(chave) => alterarVista({ chave })}
              classeGatilho={`flex shrink-0 items-center gap-1.5 text-[13px] text-text-secondary hover:bg-surface-2 hover:text-text-primary ${comArvore ? "h-9 rounded-xl border border-border bg-surface-1 px-2.5" : "h-8 rounded-lg px-2"}`}
              gatilho={({ atual }) => <><ArrowUpDown size={14} />{atual?.rotulo ?? "Ordenar"}</>}
            />
            {!comArvore && <span aria-hidden className="h-4 w-px shrink-0 bg-border" />}
            <button type="button" onClick={() => alterarVista({ dir: vista.dir === 1 ? -1 : 1 })} aria-label={vista.dir === 1 ? "Ordem crescente: inverter" : "Ordem decrescente: inverter"} title={vista.dir === 1 ? "Crescente" : "Decrescente"}
              className={comArvore ? "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary" : botaoCompacto}>
              <ArrowUp size={15} aria-hidden
                className={`transition-transform duration-200 ease-out motion-reduce:transition-none ${vista.dir === 1 ? "rotate-0" : "rotate-180"}`} />
            </button>
          </div>
          {!comArvore && (
            <div role="group" aria-label="Adicionar à pasta" className={grupoBarra}>
              <button type="button" aria-label="Nova pasta" title="Nova pasta" onClick={() => setCriandoPasta(true)} className={botaoCompacto}>
                <FolderPlus size={16} aria-hidden />
              </button>
              <button type="button" aria-label="Enviar" title="Enviar arquivos" disabled={!!enviando} onClick={() => seletorArquivos.current?.click()}
                className={`${botaoCompacto} disabled:opacity-50`}>
                <Upload size={16} aria-hidden />
              </button>
            </div>
          )}
          <div className={`relative ${grupoBarra}`} role="group" aria-label="Modo de exibição">
            <span aria-hidden className={`pointer-events-none absolute left-0.5 top-0.5 h-8 w-8 rounded-lg bg-surface-3 transition-transform duration-200 ease-out motion-reduce:transition-none ${vista.vista === "grade" ? "translate-x-full" : "translate-x-0"}`} />
            {([["lista", List, "Lista"], ["grade", LayoutGrid, "Grade"]] as const).map(([id, Icone, rotulo]) => (
              <button key={id} type="button" aria-pressed={vista.vista === id} aria-label={rotulo} title={rotulo} onClick={() => alterarVista({ vista: id })}
                className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-200 motion-reduce:transition-none ${vista.vista === id ? "text-text-primary" : "text-text-muted hover:text-text-secondary"}`}><Icone size={15} /></button>
            ))}
          </div>
          {comArvore && (
            <>
              <button type="button" onClick={() => setCriandoPasta(true)} className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-3"><FolderPlus size={16} />Nova pasta</button>
              <button type="button" disabled={!!enviando} onClick={() => seletorArquivos.current?.click()} className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-3 disabled:opacity-50"><Upload size={16} />Enviar</button>
            </>
          )}
        </div>
      ) : (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="mb-1 font-display text-2xl text-text-primary">Arquivos</h1>
            <p className="text-sm text-text-muted">Notas, tarefas e qualquer outro arquivo nas suas pastas.</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={() => setCriandoPasta(true)} className="flex min-h-9 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-3"><FolderPlus size={16} />Nova pasta</button>
            <button type="button" disabled={!!enviando} onClick={() => seletorArquivos.current?.click()} className="flex min-h-9 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-3 disabled:opacity-50"><Upload size={16} />Enviar</button>
          </div>
        </div>
      )}
      <input ref={seletorArquivos} type="file" multiple hidden aria-label="Escolher arquivos para enviar" onChange={(e) => { const lista = [...(e.target.files ?? [])]; e.target.value = ""; void enviarArquivos(lista, pastaAtual); }} />

      <div className={comArvore ? "grid grid-cols-[280px_minmax(0,1fr)] gap-4" : ""}>
        {comArvore && (
          <nav aria-label="Explorador" className="sticky top-2 flex max-h-[calc(100dvh-170px)] flex-col overflow-hidden rounded-2xl border border-border bg-surface-1">
            <div className="flex items-center gap-1 border-b border-border p-2">
              <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-surface-2 px-2 text-text-muted focus-within:ring-1 focus-within:ring-steel-400">
                <Search size={14} className="shrink-0" />
                <input value={filtro} onChange={(e) => setFiltro(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFiltro("")} placeholder="Filtrar arquivos…" aria-label="Filtrar arquivos" className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-muted" />
              </label>
              <button type="button" onClick={() => setAbertas(new Set())} aria-label="Recolher tudo" title="Recolher tudo" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-2 hover:text-text-primary"><ChevronsDownUp size={15} /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-1.5">
              {achados ? (
                <ul aria-label="Resultados do filtro">
                  {achados.length === 0 && <li className="px-2 py-3 text-[13px] text-text-muted">Nada encontrado.</li>}
                  {achados.map((a) => noArquivo(a, 0))}
                </ul>
              ) : (
                <ul role="tree" aria-label="Pastas e arquivos">
                  <li role="treeitem" aria-expanded aria-selected={pastaAtual === ""}>
                    <div className={`flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium ${pastaAtual === "" ? "bg-surface-3 text-text-primary" : "text-text-secondary hover:bg-surface-2"} ${realce("")}`} {...soltarEm("")}>
                      <button type="button" onClick={() => setPastaAtual("")} className="flex flex-1 items-center gap-1.5 text-left"><FolderOpen size={14} className="text-steel-300" />Raiz</button>
                    </div>
                    <ul role="group">{filhosNaArvore("", 0)}</ul>
                  </li>
                </ul>
              )}
            </div>
          </nav>
        )}
        <section aria-label="Conteúdo da pasta" className="min-w-0">
          {!desktop && (
            <nav aria-label="Caminho" className="mb-2 flex flex-wrap items-center gap-1 text-sm">
              <button type="button" onClick={() => setPastaAtual("")} className={`rounded-md px-1.5 py-0.5 ${trechos.length ? "text-text-secondary hover:text-text-primary" : "font-medium text-text-primary"}`}>Raiz</button>
              {trechos.map((t, i) => {
                const caminho = trechos.slice(0, i + 1).join("/");
                return <span key={caminho} className="flex items-center gap-1"><ChevronRight size={13} className="text-text-muted" /><button type="button" onClick={() => setPastaAtual(caminho)} className={`rounded-md px-1.5 py-0.5 ${i === trechos.length - 1 ? "font-medium text-text-primary" : "text-text-secondary hover:text-text-primary"}`}>{t}</button></span>;
              })}
            </nav>
          )}
          {enviando && !desktop && <p role="status" className="mb-2 text-xs text-steel-300">Enviando {Math.min(enviando.feitos + 1, enviando.total)} de {enviando.total}…</p>}
          {desktop && enviando && <p role="status" className="mb-2 flex min-h-8 items-center text-xs text-steel-300">Enviando {Math.min(enviando.feitos + 1, enviando.total)} de {enviando.total}…</p>}
          {erroVisivel && pastaBloqueada && !visaoCombinada ? (
            <div role="status" className="mx-auto mt-10 flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-border bg-surface-1 p-6 text-center">
              <Lock size={28} className="text-steel-300" aria-hidden="true" />
              <p className="text-sm text-text-primary">Esta pasta está trancada.</p>
              <button type="button" onClick={() => { const t = trancaQueCobre(estadoSeguro, pastaAtual); setDestrancando({ pasta: t?.pasta ?? pastaAtual, propria: !!t?.propria }); }} className="min-h-11 rounded-xl bg-steel-500 px-5 text-sm font-semibold text-white">Destrancar</button>
            </div>
          ) : erroVisivel ? <EstadoErro mensagem={erroVisivel} onTentarDeNovo={() => notificar()} /> : !conteudoVisivel ? <EstadoCarregando texto={visaoCombinada ? "Reunindo pastas…" : "Carregando…"} /> : (
            <div ref={cartao} style={desktop && alturaLista ? { height: alturaLista } : undefined} role="grid" aria-label="Arquivos" aria-multiselectable={desktop} tabIndex={-1} onKeyDown={teclaNaLista} {...soltarEm(pastaAtual)}
              onMouseDown={iniciarRetangulo}
              onContextMenu={(e) => {
                // Botão direito no espaço vazio (as linhas têm o menu delas).
                if (!desktop || (e.target as HTMLElement).closest("[role=row]")) return;
                e.preventDefault();
                setSelecao(new Set());
                setMenuVazio({ x: e.clientX, y: e.clientY });
              }}
              onClick={(e) => { if (ignorarClique.current) return; if (e.target === e.currentTarget) setSelecao(new Set()); }}
              className={`rounded-2xl border border-border bg-surface-1 outline-none ${desktop ? "flex flex-col overflow-y-auto [&>*]:shrink-0" : "overflow-hidden"} ${realce(pastaAtual)}`}>
              {desktop && vista.vista === "lista" && (
                <div role="row" style={{ gridTemplateColumns: modeloColunas }} className="sticky top-0 z-10 grid gap-3 border-b border-border bg-surface-1 px-3 py-2">
                  {cabecalho("nome", "Nome")}{colunas.map((c) => <Fragment key={c.id}>{cabecalho(c.id, c.rotulo, c.direita ? "justify-end" : "")}</Fragment>)}<span role="columnheader" aria-label="Ações" />
                </div>
              )}
              {visiveis.length === 0 && (
                <div className="flex flex-col items-center gap-2 px-4 py-14 text-center text-text-muted">
                  <FolderOpen size={34} strokeWidth={1.3} />
                  <p className="text-sm">{filtroPasta || nFiltros ? "Nada encontrado nesta pasta." : desktop ? "Esta pasta está vazia. Solte arquivos aqui para enviar." : "Esta pasta está vazia."}</p>
                </div>
              )}

              {desktop && vista.vista === "grade" ? (
                (() => {
                  const celula = (linha: Linha, emFaixa: boolean) => {
                    const selecionada = selecao.has(linha.caminho);
                    const comMiniatura = miniatura !== "desligada" && !!linha.arquivo?.id && (linha.arquivo.tipo === "nota" || linha.arquivo.tipo === "tarefa");
                    const s = !linha.pasta && !linha.arquivo?.tipo && linha.arquivo?.categoria !== "markdown" && (marca === "ambos" || marca === "selo") ? selo(linha.arquivo!) : null;
                    return (
                      <div
                        key={linha.caminho}
                        role="row"
                        aria-selected={selecionada}
                        data-caminho={linha.caminho}
          onPointerDown={(e) => arrastar(e, linha)}
                        onClick={(e) => clicar(linha, e)}
                        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); clicar(linha, e); } }}
                        onDoubleClick={(e) => abrir(linha, e)}
                        onContextMenu={(e) => abrirMenuCtx(linha, e)}
                        onKeyDown={(e) => { if (e.key === "Enter") abrir(linha); }}
                        tabIndex={0}
                        className={`group relative flex cursor-default select-none rounded-xl text-center ${arquivada(linha) ? `${CLASSE_ITEM_ARQUIVADO} ` : ""}${emFaixa ? "h-10 max-w-[220px] shrink-0 flex-row items-center gap-2 border border-border bg-surface-2 pl-3 pr-9 text-left" : `min-h-[112px] flex-col items-center gap-2 px-2 pb-2 ${comMiniatura ? "pt-2" : "pt-4"}`} focus-visible:outline-none ${selecionada ? "bg-steel-500/20 ring-2 ring-steel-400" : ""} ${linha.pasta ? realce(linha.caminho) : ""}`}
                        {...(linha.pasta ? soltarEm(linha.caminho) : {})}
                      >
                        <span className={`absolute right-1 top-1 ${selecionada ? "" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"}`}>{acoes(linha)}</span>
                        {comMiniatura
                          ? <MiniaturaItem tipo={linha.arquivo!.tipo!} id={linha.arquivo!.id!} versao={linha.arquivo!.modificado_em ?? ""} titulo={nomeExibido(linha)} />
                          : iconeDaLinha(linha, emFaixa ? 20 : 38)}
                        {editandoNome(linha) ? campoDeNome(linha, true) : <span title={emFaixa ? nomeExibido(linha) : undefined} className={`${emFaixa ? "min-w-0 truncate" : "line-clamp-2 w-full break-words"} text-[13px] leading-snug ${linha.arquivo?.fora_do_padrao ? "text-error" : "text-text-primary"} ${estiloDoNome(linha)}`}>{nomeExibido(linha)}</span>}
                        {!emFaixa && <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wide text-text-muted">{arquivada(linha) && <Archive size={10} aria-hidden />}{arquivada(linha) ? "Arquivada" : s ?? (linha.pasta ? "Pasta" : linha.arquivo?.tipo ? rotuloDe(linha) : "")}</span>}
                        {visaoCombinada && <span className="w-full truncate text-xs text-text-muted" title={linha.caminho}>{pai(linha.caminho) || "Raiz"}</span>}
                        {!!linha.arquivo?.anexos?.length && <span className="absolute left-1 top-1"><BadgeAnexos quantidade={linha.arquivo.anexos.length} aberto={false} aoAlternar={() => abrir(linha)} /></span>}
                      </div>
                    );
                  };
                  const pastasGrade = visiveis.filter((l) => l.pasta);
                  const demais = visiveis.filter((l) => !l.pasta);
                  return (
                    <>
                      {pastasGrade.length > 0 && <div className="flex flex-wrap gap-1.5 p-2 pb-0">{pastasGrade.map((l) => celula(l, true))}</div>}
                      {demais.length > 0 && <div className="grid gap-1.5 p-2" style={{ gridTemplateColumns: `repeat(auto-fill,minmax(${miniatura === "desligada" ? 132 : LARGURA_MINIATURA[miniatura]}px,1fr))` }}>{demais.map((l) => celula(l, false))}</div>}
                    </>
                  );
                })()
              ) : visiveis.map((linha) => {
                const selecionada = selecao.has(linha.caminho);
                const vermelho = linha.arquivo?.fora_do_padrao;
                const s = !linha.pasta && !linha.arquivo?.tipo && linha.arquivo?.categoria !== "markdown" && (marca === "ambos" || marca === "selo") ? selo(linha.arquivo!) : null;
                const anexos = linha.arquivo?.anexos ?? [];
                const aberto = anexos.length > 0 && anexosAbertos.has(linha.caminho);
                return (
                  <Fragment key={linha.caminho}>
                  <div
                    role="row"
                    aria-selected={selecionada}
                    data-caminho={linha.caminho}
          onPointerDown={(e) => arrastar(e, linha)}
                    onClick={(e) => clicar(linha, e)}
                        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); clicar(linha, e); } }}
                    onDoubleClick={(e) => desktop && abrir(linha, e)}
                    onContextMenu={(e) => abrirMenuCtx(linha, e)}
                    onKeyDown={(e) => { if (e.key === "Enter") abrir(linha); }}
                    tabIndex={0}
                    data-fora-do-padrao={vermelho || undefined}
                    style={desktop ? { gridTemplateColumns: modeloColunas } : undefined}
                    className={`group grid min-h-11 cursor-default select-none items-center gap-3 border-b border-border/70 px-3 text-sm last:border-b-0 focus-visible:outline-none ${arquivada(linha) ? `${CLASSE_ITEM_ARQUIVADO} ` : ""}${desktop ? "" : "grid-cols-[minmax(0,1fr)_auto_32px]"} border-l-[3px] ${selecionada ? "border-l-steel-400 bg-steel-500/20" : `border-l-transparent`} ${linha.pasta ? realce(linha.caminho) : ""}`}
                    {...(linha.pasta ? soltarEm(linha.caminho) : {})}
                  >
                    <span role="gridcell" className="flex min-w-0 items-center gap-2.5">
                      {marcadorDaLinha(linha)}
                      <span className={`flex min-w-0 flex-col ${editandoNome(linha) ? "flex-1" : ""}`}>
                        {editandoNome(linha) ? campoDeNome(linha) : <span className={`truncate ${vermelho ? "text-error" : "text-text-primary"} ${estiloDoNome(linha)}`}>{nomeExibido(linha)}</span>}
                        {visaoCombinada && <span className="truncate text-xs text-text-muted" title={linha.caminho}>{pai(linha.caminho) || "Raiz"}</span>}
                      </span>
                      {linha.pasta && espaco === "pessoal" && estadoSeguro?.pastas.some((p) => p.pasta === linha.caminho) && (
                        <Lock size={13} className="shrink-0 text-steel-300" aria-label="Pasta trancada" />
                      )}
                      {arquivada(linha) && !colunaStatusVisivel && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-text-muted" title={linha.arquivo?.tipo === "nota" ? "Nota arquivada" : "Tarefa arquivada"}>
                          <Archive size={10} aria-hidden />Arquivada
                        </span>
                      )}
                      {anexos.length > 0 && <BadgeAnexos quantidade={anexos.length} aberto={aberto} aoAlternar={() => alternarAnexos(linha.caminho)} />}
                    </span>
                    {desktop ? colunas.map((c) => <Fragment key={c.id}>{celulaDaColuna(c.id, linha, vermelho)}</Fragment>) :<span role="gridcell" className="text-text-muted">{linha.pasta ? <ChevronRight size={16} /> : <span className="text-xs">{rotuloDe(linha)}</span>}</span>}
                    <span role="gridcell" className={selecionada ? "" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"}>{acoes(linha)}</span>
                  </div>
                  {anexos.length > 0 && (
                    <div role="rowgroup" aria-hidden={!aberto} {...(!aberto ? { inert: "" } : {})}
                      className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${aberto ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                      <div role="presentation" className="min-h-0 overflow-hidden">
                        {anexos.map((m) => (
                          <div key={m.caminho} role="row" tabIndex={aberto ? 0 : -1}
                            onDoubleClick={(e) => desktop && abrirDocumento(rotaDoAnexo(m), e)}
                            onKeyDown={(e) => { if (e.key === "Enter") abrirDocumento(rotaDoAnexo(m)); }}
                            style={desktop ? { gridTemplateColumns: modeloColunas } : undefined}
                            className={`grid min-h-9 cursor-default select-none items-center gap-3 border-b border-border/70 bg-surface-2/40 px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-steel-400 ${desktop ? "" : "grid-cols-[minmax(0,1fr)_auto]"}`}>
                            <span role="gridcell" className="flex min-w-0 items-center gap-2.5 pl-7">
                              <IconeArquivo a={anexoComoArquivo(m)} personalizados={iconesExtensao} size={16} className="text-text-muted" />
                              <span className="truncate text-text-secondary">{anexoComoArquivo(m).nome}</span>
                            </span>
                            {desktop ? <>
                              {colunas.map((c) => <span key={c.id} role="gridcell" className={`text-xs text-text-muted ${c.id === "tamanho" ? "text-right" : ""}`}>{c.id === "tipo" ? "anexo" : c.id === "tamanho" ? tamanho(m.tamanho_bytes) : ""}</span>)}
                              <span role="gridcell" />
                            </> :<span role="gridcell" className="text-xs text-text-muted">{tamanho(m.tamanho_bytes)}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  </Fragment>
                );
              })}
          {desktop && (
            <p className="sticky bottom-0 z-10 mt-auto flex h-8 items-center gap-3 border-t border-border bg-surface-1 px-3 text-xs text-text-muted" aria-live="polite">
              <span>
                {[
                  quantasPastas ? plural(quantasPastas, "pasta", "pastas") : "",
                  quantasNotas ? plural(quantasNotas, "nota", "notas") : "",
                  quantasTarefas ? plural(quantasTarefas, "tarefa", "tarefas") : "",
                  quantasMidias ? plural(quantasMidias, "mídia", "mídias") : "",
                  outrosArquivos ? plural(outrosArquivos, "arquivo", "arquivos") : "",
                  espacoUsado ? tamanho(espacoUsado) : "",
                ].filter(Boolean).join(" · ") || "Nenhum item"}
              </span>
              {!visaoCombinada && resumo && resumo.pastas > 0 && (
                <span className="hidden truncate xl:block" title="Total da pasta, contando as subpastas">
                  Com subpastas: {[resumo.pastas ? plural(resumo.pastas, "pasta", "pastas") : "", resumo.notas ? plural(resumo.notas, "nota", "notas") : "", resumo.tarefas ? plural(resumo.tarefas, "tarefa", "tarefas") : "", resumo.midias ? plural(resumo.midias, "mídia", "mídias") : "", resumo.arquivos - resumo.notas - resumo.tarefas - resumo.midias > 0 ? plural(resumo.arquivos - resumo.notas - resumo.tarefas - resumo.midias, "arquivo", "arquivos") : "", tamanho(resumo.bytes)].filter(Boolean).join(" · ")}
                </span>
              )}
              {selecao.size > 0 && <span>{selecao.size} {selecao.size === 1 ? "selecionado" : "selecionados"}{tamanhoSelecionado ? ` · ${tamanho(tamanhoSelecionado)}` : ""}</span>}
            </p>
          )}
            </div>
          )}
        </section>
      </div>
      {revisandoMidias && <RevisarMidias espaco={espaco} aoFechar={() => setRevisandoMidias(false)} aoConcluir={(m) => { setRevisandoMidias(false); avisar(m, "sucesso"); notificar(); }} />}
      {criandoPasta && <NomeDialog titulo="Nova pasta" rotulo="Nome" inicial="" botao="Criar" ocupadoTexto="Criando…" dica={pastaAtual ? `Dentro de ${pastaAtual}.` : "Na raiz."} onFechar={() => setCriandoPasta(false)} onSalvar={criarPasta} />}
      {movendo && <MoverExplorador itens={detalhesParaMover(movendo)} espaco={espaco} aoFechar={() => setMovendo(null)} aoConcluir={(r) => { r.mudancas.forEach((m) => acompanhar(m.de, m.para)); avisar(r.mensagem, "sucesso"); setMovendo(null); setSelecao(new Set()); notificar(); }} />}
      {pastaEmEdicao && (
        <EditarPasta pasta={{ ...pastaEmEdicao, contagem_itens: 0 }} tipo="nota" espaco={espaco} aoFechar={() => setPastaEmEdicao(null)}
          aoSalvar={(novo) => { if (novo !== pastaEmEdicao.caminho) acompanhar(pastaEmEdicao.caminho, novo); notificar(); }} />
      )}
      {trancando && <TrancarPastaDialog pasta={trancando} mestraConfigurada={!!estadoSeguro?.mestra.configurada} onFechar={() => setTrancando(null)} />}
      {destrancando && <DesbloquearPastaDialog pasta={destrancando.pasta} propria={destrancando.propria} onFechar={() => setDestrancando(null)} />}
      {renomeando && !desktop && <RenomearDialog linha={renomeando} onFechar={() => setRenomeando(null)} onSalvar={(novo) => renomear(renomeando, novo)} />}
      {retangulo && <div aria-hidden className="pointer-events-none fixed z-50 rounded-sm border border-steel-400 bg-steel-500/20" style={{ left: retangulo.l, top: retangulo.t, width: retangulo.w, height: retangulo.h }} />}
      {menuVazio && <MenuExplorador x={menuVazio.x} y={menuVazio.y} rotulo={pastaAtual ? pastaAtual.split("/").pop()! : "Raiz"} aoFechar={() => setMenuVazio(null)} itens={[
        { rotulo: "Nova pasta", icone: FolderPlus, acao: () => setCriandoPasta(true) },
        { rotulo: "Enviar arquivos", icone: Upload, acao: () => seletorArquivos.current?.click() },
        { rotulo: "Revisar mídias órfãs e duplicadas", icone: Paperclip, acao: () => setRevisandoMidias(true) },
        ...(visiveis.length ? [{ rotulo: "Selecionar tudo", icone: Check, acao: () => setSelecao(new Set(visiveis.map((l) => l.caminho))) }] : []),
        { rotulo: vista.vista === "lista" ? "Ver em grade" : "Ver em lista", icone: vista.vista === "lista" ? LayoutGrid : List, acao: () => alterarVista({ vista: vista.vista === "lista" ? "grade" : "lista" }) },
        ...(pastaAtual ? [{ rotulo: "Subir uma pasta", icone: ArrowUp, acao: () => setPastaAtual(pai(pastaAtual)) }] : []),
        { rotulo: "Atualizar", icone: RotateCw, acao: () => notificar() },
      ]} />}
      {desktop && <BarraSelecaoArquivos
        total={selecao.size}
        espaco={espaco}
        acoes={emLote}
        painel={painelBarra}
        aoMudarPainel={setPainelBarra}
        temArquivos={arquivosMarcados.length > 0}
        aoAbrirEmGuias={abrirMarcadosEmGuias}
        aoMover={() => setMovendo([...selecao])}
        aoExcluir={() => setExcluindo([...selecao])}
        aoLimpar={() => setSelecao(new Set())}
      />}
      {menuCtx && <MenuExplorador x={menuCtx.x} y={menuCtx.y} rotulo={nomeExibido(menuCtx.linha)} itens={itensDoMenuCtx(menuCtx.linha)} aoFechar={() => setMenuCtx(null)} />}
      <ConfirmDeleteDialog
        open={!!excluindo}
        busy={apagando}
        title={excluindo?.length === 1 ? `Excluir ${excluindo[0].split("/").pop()}?` : `Excluir ${excluindo?.length ?? 0} itens?`}
        description={excluindo?.some((c) => linhas.find((l) => l.caminho === c)?.pasta) ? "Vai para a Lixeira com tudo o que tem dentro. Você pode restaurar depois." : "Vai para a Lixeira. Você pode restaurar depois."}
        confirmLabel="Excluir"
        busyLabel="Excluindo…"
        onCancel={() => setExcluindo(null)}
        onConfirm={() => excluindo && void excluir(excluindo)}
      />
    </div>
  );
}
