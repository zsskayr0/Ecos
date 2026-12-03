import type { ModoVisualizacao } from "@/components/common/ViewModeToggle";
import type { EstadoFiltros } from "@/components/views/filtros/modelo";
import type { FeedItem } from "@/lib/types";
import { ESTADO_VAZIO } from "@/components/views/filtros/modelo";

export const CAMPOS_VISAO = {
  status: "Status", prioridade: "Prioridade", prazo: "Prazo", duracao: "Duração",
  pasta: "Pasta", equipe: "Equipe", tags: "Tags", criada: "Criação", editada: "Última edição", dono: "Proprietário",
  revisao: "Revisão",
} as const;
export type CampoVisao = keyof typeof CAMPOS_VISAO;
export type AgrupamentoVisao = "status" | "prioridade" | "pasta" | "equipe" | "tags" | "dono";
export type DataVisao = "prazo" | "agendada" | "criada" | "editada";
export type LayoutVisao = ModoVisualizacao | "calendario" | "linha-do-tempo" | "grafico";
export const OPERADORES_VISAO = { contem: "Contém", igual: "É igual a", diferente: "É diferente de", vazio: "Está vazio", preenchido: "Está preenchido" } as const;
export interface RegraVisao {
  campo: CampoVisao | "titulo";
  operador: keyof typeof OPERADORES_VISAO;
  valor: string;
}
/** Quais pastas a Visão enxerga, a partir da pasta aberta: tudo (inclusive pastas dentro de pastas), a pasta e o que há dentro dela, ou só o que está direto nela. */
export type EscopoPastas = "todas" | "atual" | "nenhuma";
export const ESCOPOS_PASTAS: Record<EscopoPastas, string> = { todas: "Todas as pastas", atual: "Pasta atual", nenhuma: "Nenhuma pasta (só a raiz da pasta)" };
export const AGRUPAMENTOS: AgrupamentoVisao[] = ["status", "prioridade", "pasta", "equipe", "tags", "dono"];
export const DATAS_VISAO: Record<DataVisao, string> = { prazo: "Prazo", agendada: "Data agendada", criada: "Criação", editada: "Última edição" };

export function camposDaVisao(contexto: "notas" | "tarefas"): CampoVisao[] {
  return (Object.keys(CAMPOS_VISAO) as CampoVisao[]).filter((campo) =>
    contexto === "tarefas" ? campo !== "revisao" : !["status", "prioridade", "prazo", "duracao"].includes(campo));
}

/** Campos mostrados à direita de cada linha quando a Visão em lista ainda não escolheu os seus. */
export function camposPadraoDaLista(contexto: "notas" | "tarefas"): CampoVisao[] {
  return contexto === "tarefas" ? ["prazo", "pasta", "tags"] : ["pasta", "tags", "editada"];
}

/** Definição compartilhada pela conta; a seleção ativa pertence ao aparelho. */
export interface VisualizacaoPersonalizada {
  id: string;
  nome: string;
  contexto: "notas" | "tarefas";
  modo: LayoutVisao;
  modoMobile: LayoutVisao;
  filtros: EstadoFiltros;
  campos?: CampoVisao[];
  agrupar?: AgrupamentoVisao | null;
  /** Board agrupado: grupos como colunas lado a lado ou como mosaico (grade que quebra em linhas). Ausente = colunas. */
  /** "secoes" é o nome antigo do mosaico. */
  disposicao?: "colunas" | "mosaico" | "secoes";
  data?: DataVisao;
  /** Ausente = pasta atual. */
  escopoPastas?: EscopoPastas;
  regras?: RegraVisao[];
  combinar?: "todas" | "qualquer";
  posicao?: number;
}

// "canvas" continua aceito só para ler visões antigas (vira Feed em `lerVisualizacoes`).
const MODOS = new Set<string>(["cards", "lista", "tabela", "grade", "board", "kanban", "agrupada", "matriz", "canvas", "calendario", "linha-do-tempo", "grafico"]);
const STATUS = new Set(["pendente", "atrasada", "concluida", "arquivada", "ativas", "todos"]);
const PRIORIDADES = new Set(["todas", "alta", "media", "baixa"]);
const ORDENS = new Set(["relevancia", "edicao", "criacao", "titulo", "prioridade", "agenda", "status", "duracao", "pasta", "equipe", "tags", "dono"]);
const listaDeTexto = (valor: unknown): valor is string[] => Array.isArray(valor) && valor.every((v) => typeof v === "string");
const possui = (objeto: object, chave: unknown) => typeof chave === "string" && Object.prototype.hasOwnProperty.call(objeto, chave);

/** Não confia em dados sincronizados ou gravados por versões antigas. */
export function lerVisualizacoes(valor: unknown): VisualizacaoPersonalizada[] {
  if (!Array.isArray(valor)) return [];
  // A vista Canvas saiu das listas (2026-12-02; o Canvas virou a mesa em /canvas): a inicial some, as próprias viram Feed.
  const semCanvas = (m: string): LayoutVisao => (m === "canvas" ? "cards" : m) as LayoutVisao;
  return lerVisualizacoesBrutas(valor)
    .filter((v) => !(v.id.startsWith("inicial:") && v.id.endsWith(":canvas")))
    .map((v) => ({ ...v, modo: semCanvas(v.modo), modoMobile: semCanvas(v.modoMobile) }));
}

function lerVisualizacoesBrutas(valor: any[]): VisualizacaoPersonalizada[] {
  return valor.filter((v): v is VisualizacaoPersonalizada =>
    !!v && typeof v === "object" && typeof v.id === "string" && !!v.id &&
    typeof v.nome === "string" && !!v.nome.trim() && (v.contexto === "notas" || v.contexto === "tarefas") &&
    MODOS.has(v.modo) && MODOS.has(v.modoMobile) && !!v.filtros && typeof v.filtros === "object" &&
    STATUS.has(v.filtros.status) && PRIORIDADES.has(v.filtros.prioridade) && typeof v.filtros.equipe === "string" &&
    ORDENS.has(v.filtros.ordem) && (v.filtros.ordemDirecao === 1 || v.filtros.ordemDirecao === -1) && typeof v.filtros.busca === "string" &&
    listaDeTexto(v.filtros.pastas) && listaDeTexto(v.filtros.tags) && listaDeTexto(v.filtros.donos) &&
    (v.contexto === "tarefas" || (![v.modo, v.modoMobile].some((modo) => modo === "matriz" || modo === "agrupada"))) &&
    (v.campos === undefined || (listaDeTexto(v.campos) && v.campos.every((campo: string) => possui(CAMPOS_VISAO, campo)))) &&
    (v.agrupar == null || AGRUPAMENTOS.includes(v.agrupar)) &&
    (v.disposicao === undefined || v.disposicao === "secoes" || v.disposicao === "mosaico" || v.disposicao === "colunas") &&
    (v.data === undefined || (possui(DATAS_VISAO, v.data) && (v.contexto === "tarefas" || v.data === "criada" || v.data === "editada"))) &&
    (v.escopoPastas === undefined || possui(ESCOPOS_PASTAS, v.escopoPastas)) &&
    (v.posicao === undefined || Number.isFinite(v.posicao)) &&
    (v.combinar === undefined || v.combinar === "todas" || v.combinar === "qualquer") &&
    (v.regras === undefined || (Array.isArray(v.regras) && v.regras.every((r: Partial<RegraVisao>) =>
      r && (r.campo === "titulo" || possui(CAMPOS_VISAO, r.campo)) &&
      possui(OPERADORES_VISAO, r.operador) && typeof r.valor === "string"))));
}

export function modoDaVisualizacao(v: VisualizacaoPersonalizada, desktop: boolean): LayoutVisao {
  return desktop ? v.modo : v.modoMobile;
}

export function visualizacoesDaConta(prefs: { visualizacoes: unknown; visualizacoesIniciadas?: boolean }): VisualizacaoPersonalizada[] {
  const salvas = lerVisualizacoes(prefs.visualizacoes);
  if (prefs.visualizacoesIniciadas) return salvas;
  const comuns = [
    ["tabela", "Tabela", "lista"], ["grade", "Grade", "grade"], ["board", "Board", "cards"],
    ["cards", "Feed", "cards"], ["lista", "Lista", "lista"],
  ] as const;
  const tarefas = [...comuns, ["matriz", "Matriz", "matriz"], ["agrupada", "Agrupada", "agrupada"]] as const;
  const iniciais = (["notas", "tarefas"] as const).flatMap((contexto) =>
    (contexto === "notas" ? comuns : tarefas).map(([modo, nome, modoMobile]): VisualizacaoPersonalizada => ({
      id: `inicial:${contexto}:${modo}`, contexto, modo, nome, modoMobile, filtros: ESTADO_VAZIO,
    })));
  const ids = new Set(salvas.map((visao) => visao.id));
  return [...iniciais.filter((visao) => !ids.has(visao.id)), ...salvas];
}

export function ordenarVisualizacoes(visualizacoes: VisualizacaoPersonalizada[]) {
  return visualizacoes.map((visao, indice) => ({ visao, posicao: visao.posicao ?? indice }))
    .sort((a, b) => a.posicao - b.posicao || a.visao.id.localeCompare(b.visao.id));
}

export function dataDoItem(item: FeedItem, campo: DataVisao): string {
  if (campo === "criada") return item.criadoEm ?? "";
  if (campo === "editada") return item.atualizadoEm ?? "";
  if (item.tipo !== "tarefa") return "";
  return (campo === "agendada" ? item.scheduledAt : item.dueDate) ?? "";
}

export function diaDoItem(item: FeedItem, campo: DataVisao): string {
  const iso = dataDoItem(item, campo);
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return new Date(iso).toLocaleDateString("sv-SE");
}

export function valorDoCampo(item: FeedItem, campo: CampoVisao): string {
  switch (campo) {
    case "status": return item.tipo === "tarefa" ? ({ pendente: "Pendente", concluida: "Concluída", arquivada: "Arquivada" })[item.status] : "";
    case "prioridade": return item.tipo === "tarefa" ? ({ alta: "Alta", media: "Média", baixa: "Baixa" })[item.prioridade] : "";
    case "duracao": return item.tipo === "tarefa" ? `${item.durationMin} min` : "";
    case "pasta": return (item.tipo === "nota" ? item.pastaId : item.pasta) ?? "";
    case "equipe": return item.origemEquipe?.nome ?? "Pessoal";
    case "tags": return item.tags?.join(", ") ?? "";
    case "dono": return item.dono.nome;
    case "revisao": return item.tipo === "nota" ? (item.ultimaRevisaoEm ? "Revisada" : "Não revisada") : "";
    default: return diaDoItem(item, campo).split("-").reverse().join("/");
  }
}

/** Um item com várias tags pode aparecer em mais de um grupo. */
/** Agrupar por pasta junta tudo o que está sob a mesma pasta de primeiro nível (a partir da pasta aberta): Design e Bugs, dentro de Ecos App, ficam no grupo Ecos App. */
export function pastaDeGrupo(item: FeedItem, base = ""): string {
  const pasta = (item.tipo === "nota" ? item.pastaId : item.pasta) ?? "";
  const relativa = base && pasta.startsWith(`${base}/`) ? pasta.slice(base.length + 1) : base && pasta === base ? "" : pasta;
  return relativa.split("/")[0] ?? "";
}

export function gruposDaVisao(itens: FeedItem[], campo: AgrupamentoVisao | null, pastaBase = "") {
  const grupos = new Map<string, FeedItem[]>();
  for (const item of itens) {
    const chaves = campo === "tags" ? [...new Set(item.tags)] : campo === "pasta" ? [pastaDeGrupo(item, pastaBase)] : campo ? [valorDoCampo(item, campo)] : [""];
    for (const chave of chaves.length ? chaves : [""]) {
      if (!grupos.has(chave)) grupos.set(chave, []);
      grupos.get(chave)!.push(item);
    }
  }
  return [...grupos].map(([chave, itens]) => ({ chave, nome: chave || (campo === "pasta" && pastaBase ? "Nesta pasta" : "Sem valor"), itens }));
}

/** Recorta os itens pelo escopo de pastas da Visão, tendo `base` como a pasta aberta ("" = raiz). */
export function aplicaEscopoDePastas(itens: FeedItem[], escopo: EscopoPastas | undefined, base: string): FeedItem[] {
  const modo = escopo ?? "atual";
  if (modo === "todas") return itens;
  const pastaDe = (item: FeedItem) => (item.tipo === "nota" ? item.pastaId : item.pasta) ?? "";
  if (modo === "nenhuma") return itens.filter((item) => pastaDe(item) === base);
  if (!base) return itens;
  return itens.filter((item) => { const pasta = pastaDe(item); return pasta === base || pasta.startsWith(`${base}/`); });
}

export function aplicaRegrasDaVisao(item: FeedItem, visao?: VisualizacaoPersonalizada): boolean {
  if (!visao?.regras?.length) return true;
  const normalizar = (valor: string) => valor.trim().normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
  const corresponde = ({ campo, operador, valor }: RegraVisao) => {
    const textos = (campo === "tags" ? item.tags ?? [] : [campo === "titulo" ? item.titulo : valorDoCampo(item, campo)]).map(normalizar).filter(Boolean);
    const alvo = normalizar(valor);
    switch (operador) {
      case "vazio": return !textos.length;
      case "preenchido": return textos.length > 0;
      case "igual": return textos.includes(alvo);
      case "diferente": return !textos.includes(alvo);
      case "contem": return textos.some((texto) => texto.includes(alvo));
    }
  };
  return visao.combinar === "qualquer" ? visao.regras.some(corresponde) : visao.regras.every(corresponde);
}
