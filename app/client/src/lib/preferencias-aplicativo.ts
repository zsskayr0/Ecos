export type IdiomaAplicativo = "pt-BR" | "en-US" | "es-ES";
export type FormatoLink = "curto" | "relativo" | "absoluto";
export type ExcluirAnexos = "perguntar" | "automatico" | "manter";
export type DestinoExclusao = "sistema" | "ecos" | "permanente";
export type EstiloPastas = "grade" | "compacta";
/** Ordem das pastas nas telas de Notas e Tarefas (as fixadas ficam sempre no topo). */
export type OrdemPastas = "padrao" | "nome" | "itens" | "uso";
/** Como a árvore lateral marca os arquivos que não são nota nem tarefa: selo com a extensão, ícone, os dois ou nada. */
export type MarcaArquivo = "ambos" | "selo" | "icone" | "nenhum";
/** Colunas que a lista da tela de Arquivos pode mostrar depois do nome. */
export type ColunaArquivos = "tipo" | "tamanho" | "modificado" | "status" | "prioridade" | "prazo" | "tags" | "proprietario";
export type AltoContraste = "sistema" | "ligado" | "desligado";
export type FormatoData = "completa" | "curta" | "mdy" | "dmy" | "ymd" | "relativo";
export type PrioridadePadrao = "baixa" | "media" | "alta";
export type VisualizacaoTarefasDesktop = "tabela" | "grade" | "board" | "kanban" | "matriz";
export type VisualizacaoTarefasMobile = "cards" | "lista" | "agrupada";
import type { ModoTagsPadrao } from "./tags-pasta";
export type DataNovaTarefa = "nenhuma" | "hoje" | "amanha" | "em7dias";
export type PastaNovoItem = "contexto" | "fixa" | "nenhuma";

/** Data (AAAA-MM-DD, no relógio local) que a preferência pede para uma tarefa nova; "" = sem data. */
export function dataPadraoNovaTarefa(modo: DataNovaTarefa, agora = new Date()): string {
  if (modo === "nenhuma") return "";
  const d = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + (modo === "amanha" ? 1 : modo === "em7dias" ? 7 : 0));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Escalas da interface, em % do tamanho original. */
export const ESCALAS_INTERFACE = [90, 100, 110, 125] as const;
export type EscalaInterface = (typeof ESCALAS_INTERFACE)[number];
export type ReduzirMovimento = "sistema" | "ligado" | "desligado";

/** Modo de escrita: quando um traço à mão vira figura geométrica (linha, círculo, retângulo, triângulo). */
export type FormasEscrita = "segurar" | "ao-soltar" | "desligado";
export type FonteNota = "padrao" | "serifa" | "sistema" | "mono";
export type LarguraNota = "padrao" | "estreita" | "media" | "larga" | "toda";
export type PapelNota = "desligado" | "a4" | "carta";
export type MargemPagina = "estreita" | "normal" | "larga";

export interface PreferenciasAplicativo {
  /** Modo de escrita: reconhecimento de figuras ao segurar a caneta parada, ao soltar, ou desligado. */
  escritaFormas: FormasEscrita;
  /** Modo de escrita: quanto tempo (ms) a caneta parada espera antes de encaixar a figura (só em "segurar"). */
  escritaEsperaFormaMs: number;
  idioma: IdiomaAplicativo;
  aceleracaoHardware: boolean;
  corretorOrtografico: boolean;
  idiomaCorretor: IdiomaAplicativo;
  formatoLink: FormatoLink;
  atualizarLinks: boolean;
  usarWikilinks: boolean;
  confirmarExclusao: boolean;
  excluirAnexos: ExcluirAnexos;
  destinoExclusao: DestinoExclusao;
  /** Pastas aparecem abertas ao entrar em Notas e Tarefas (padrão: ocultas). */
  pastasVisiveis: boolean;
  /** `grade`: blocos quadrados; `compacta`: blocos baixos, um nome por linha, como uma lista em grade. */
  estiloPastas: EstiloPastas;
  /** `padrao`: a ordem do servidor; `nome` (A–Z); `itens`: mais itens primeiro; `uso`: mais abertas neste aparelho. */
  ordemPastas: OrdemPastas;
  /** Desktop: menu lateral enxuto (Início, Agenda, Tarefas, Eventos, Cofre) com a árvore de arquivos embaixo. */
  modoExplorador: boolean;
  /** Modo explorador: "trilho" = todos os módulos num trilho de ícones com a árvore à direita; "empilhado" = só alguns módulos no alto e a árvore embaixo. */
  exploradorLayout: "trilho" | "empilhado";
  /** No modo Explorador, a prioridade define a cor do ícone de tarefa. */
  exploradorColorirPrioridade: boolean;
  /** Marca dos arquivos que não são nota nem tarefa na árvore lateral. */
  exploradorMarcaArquivo: MarcaArquivo;
  /** Ícone escolhido por extensão (sem ponto, minúscula) na árvore lateral; sem entrada vale o ícone padrão do tipo. */
  exploradorIconesExtensao: Record<string, string>;
  /** Tela de Arquivos (lista): colunas mostradas depois do nome, na ordem em que aparecem. */
  exploradorColunas: ColunaArquivos[];
  /** Tela de Arquivos (lista): checkbox para concluir a tarefa no lugar do ícone. */
  exploradorCheckboxTarefa: boolean;
  /** Tela de Arquivos: a barra de endereço mostra sugestões de pastas enquanto você digita. */
  arquivosSugestoesCaminho: boolean;
  /** Miniatura (página A4 com o começo do texto) de notas e tarefas na grade de Arquivos. */
  arquivosMiniatura: "desligada" | "pequena" | "media" | "grande";
  /** `sistema` segue `prefers-contrast: more` do sistema operacional. */
  altoContraste: AltoContraste;
  /** Calendários (Agenda, seletores de data) começam a semana na segunda em vez do domingo. */
  semanaComecaSegunda: boolean;
  /** Formato padrão das datas mostradas no app. */
  formatoData: FormatoData;

  /* Uso diário */
  /** Prioridade que uma tarefa nova já traz preenchida. */
  tarefaPrioridade: PrioridadePadrao;
  /** Duração estimada (minutos) que uma tarefa nova já traz. */
  tarefaDuracaoMin: number;
  /** Nota/tarefa nova já abre com o cursor no título (computador). */
  tituloNovoComFocoDesktop: boolean;
  /** O mesmo no celular (onde isso também abre o teclado). */
  tituloNovoComFocoCelular: boolean;
  /** Notas existentes abrem já em edição (desligado: em visualização). */
  notaAbreEditando: boolean;
  /** No celular, a nota aberta para leitura usa Fluido (texto que reflui) ou Página (folha A4 com zoom). Notas com escrita à mão ficam sempre em Página. */
  notaModoLeitura: "fluido" | "pagina";
  /** O mesmo, para a nota em edição. */
  notaModoEdicao: "fluido" | "pagina";
  /** Tarefas existentes abrem a descrição já em edição (desligado: em visualização). */
  tarefaAbreEditando: boolean;
  /** No modo Focus o painel lateral "Opções" começa recolhido (padrão) ou aberto. */
  focusPainelRecolhido: boolean;
  /** O painel do sumário (à esquerda) já começa aberto ao abrir uma nota ou tarefa. */
  sumarioAbertoAoAbrir: boolean;
  /** Numera os títulos das notas (1, 1.1, 1.1.1) no editor, na leitura e no PDF. */
  numerarTitulos: boolean;
  /** Põe um sumário com os títulos no início do PDF da nota (gerado na hora; nada vai para o .md). */
  sumarioNoPdf: boolean;
  /** No modo página, a primeira letra do texto (se for texto comum, sem título nem negrito) aparece maior e elevada. Desligado por padrão. */
  notaLetraInicial: boolean;
  /** As listas de tarefas abrem mostrando também as concluídas. */
  mostrarConcluidas: boolean;
  /** Concluídas aparecem só riscadas ou riscadas e em verde. */
  concluidasEstilo: "riscada" | "riscada-verde";
  visualizacaoTarefasDesktop: VisualizacaoTarefasDesktop;
  visualizacaoTarefasMobile: VisualizacaoTarefasMobile;
  /** Na captura rápida do Feed, o que a tecla Enter cria (Ctrl+Enter cria o outro). */
  capturaEnter: "nota" | "tarefa";
  /** Encaixe (passo de arrastar e redimensionar) inicial da Agenda, em minutos. */
  agendaEncaixe: 5 | 10 | 15 | 30 | 60;
  /** Agenda e Timeline mostram as contas a vencer das recorrências do Cofre (as que ainda não viraram lançamento). */
  agendaContasCofre: boolean;
  /** A aba do dia (celular) mostra, junto da programação, o histórico de atividades do dia (versão expandida da Timeline). */
  agendaAtividadeNoDia: boolean;

  /* Nova tarefa e Nova nota: como o item já nasce */
  /** Data que uma tarefa nova já traz (`hoje` = "date stick"). */
  tarefaNovaData: DataNovaTarefa;
  /** `HH:MM` que acompanha a data padrão; vazio = sem horário. Só vale quando há data padrão. */
  tarefaNovaHorario: string;
  /** `contexto`: a pasta em que a pessoa está; `fixa`: sempre a pasta escolhida; `nenhuma`: sem pasta. */
  tarefaNovaPasta: PastaNovoItem;
  tarefaNovaPastaFixa: string;
  notaNovaPasta: PastaNovoItem;
  notaNovaPastaFixa: string;
  /** Na criação maximizada de tarefa, o painel de opções já começa aberto. */
  tarefaNovaPainelAberto: boolean;
  /** Na criação maximizada de nota, o painel de opções (organização e anexos) já começa aberto. */
  notaNovaPainelAberto: boolean;
  /** De onde vêm as tags de um item novo: `hierarquia` (pasta e as de cima), `pasta` (só a própria) ou `manual` (a lista abaixo). */
  tarefaNovaTagsModo: ModoTagsPadrao;
  tarefaNovaTags: string[];
  notaNovaTagsModo: ModoTagsPadrao;
  notaNovaTags: string[];

  /* Aparência e conforto */
  escalaInterface: EscalaInterface;
  reduzirMovimento: ReduzirMovimento;

  /* Notificações (resumo e silêncio valem para os avisos gerados neste aparelho) */
  resumoDiario: boolean;
  /** `HH:MM`. */
  resumoHora: string;
  silencioAtivo: boolean;
  silencioInicio: string;
  silencioFim: string;
  /** Tipografia do texto das notas (fora do Modo de escrita, onde a coluna é fixa para a tinta alinhar). */
  notaFonte: FonteNota;
  /** Tamanho do texto em px; 0 = automático (14 no computador, 16 no celular). */
  notaTamanho: number;
  /** Entrelinha (multiplicador do tamanho); 0 = automática. Substituída por `notaLinha`; só a estimativa de páginas ainda lê. */
  notaEntrelinha: number;
  /** A altura de uma linha da nota, em px; 0 = padrão (24). Tudo na nota (texto, títulos, imagens, grade) se mede em linhas. */
  notaLinha: number;
  notaLargura: LarguraNota;
  /** Modo página: mostra a nota como folha A4/Carta, com quebras `---pagebreak`, e o PDF usa o mesmo papel e margens. */
  notaPapel: PapelNota;
  notaMargem: MargemPagina;
  /** Canvas (mesa de conexões): parcial — quem lê usa `prefsCanvas()` para completar com os padrões. */
  canvas: Partial<import("./preferencias-canvas").PreferenciasCanvas>;
  /** Visualizações criadas pela pessoa, compartilhadas entre aparelhos da conta. */
  visualizacoes: import("./visualizacoes").VisualizacaoPersonalizada[];
  visualizacoesIniciadas: boolean;
}

export const CHAVE_PREFERENCIAS_APLICATIVO = "ecos:preferencias-aplicativo:v1";
export const PADRAO_PREFERENCIAS_APLICATIVO: PreferenciasAplicativo = {
  idioma: "pt-BR",
  aceleracaoHardware: true,
  corretorOrtografico: true,
  idiomaCorretor: "pt-BR",
  formatoLink: "curto",
  atualizarLinks: true,
  usarWikilinks: true,
  confirmarExclusao: true,
  excluirAnexos: "perguntar",
  destinoExclusao: "sistema",
  pastasVisiveis: false,
  escritaFormas: "segurar",
  escritaEsperaFormaMs: 650,
  estiloPastas: "grade",
  ordemPastas: "padrao",
  modoExplorador: false,
  exploradorLayout: "trilho",
  exploradorColorirPrioridade: true,
  exploradorMarcaArquivo: "ambos",
  exploradorIconesExtensao: {},
  exploradorColunas: ["tipo", "tamanho", "modificado"],
  exploradorCheckboxTarefa: true,
  arquivosSugestoesCaminho: true,
  arquivosMiniatura: "media",
  altoContraste: "sistema",
  semanaComecaSegunda: false,
  formatoData: "dmy",
  tarefaPrioridade: "baixa",
  tarefaDuracaoMin: 5,
  tituloNovoComFocoDesktop: true,
  tituloNovoComFocoCelular: true,
  notaAbreEditando: false,
  notaModoLeitura: "fluido",
  notaModoEdicao: "fluido",
  tarefaAbreEditando: true,
  focusPainelRecolhido: true,
  sumarioAbertoAoAbrir: false,
  numerarTitulos: false,
  sumarioNoPdf: false,
  notaLetraInicial: false,
  mostrarConcluidas: false,
  concluidasEstilo: "riscada",
  visualizacaoTarefasDesktop: "tabela",
  visualizacaoTarefasMobile: "agrupada",
  capturaEnter: "nota",
  agendaEncaixe: 15,
  agendaContasCofre: true,
  agendaAtividadeNoDia: false,
  tarefaNovaData: "nenhuma",
  tarefaNovaHorario: "",
  tarefaNovaPasta: "contexto",
  tarefaNovaPastaFixa: "",
  notaNovaPasta: "contexto",
  notaNovaPastaFixa: "",
  tarefaNovaPainelAberto: true,
  notaNovaPainelAberto: true,
  tarefaNovaTagsModo: "hierarquia",
  tarefaNovaTags: [],
  notaNovaTagsModo: "hierarquia",
  notaNovaTags: [],
  escalaInterface: 100,
  reduzirMovimento: "sistema",
  resumoDiario: false,
  resumoHora: "08:00",
  silencioAtivo: false,
  silencioInicio: "22:00",
  silencioFim: "07:00",
  notaFonte: "padrao",
  notaTamanho: 0,
  notaEntrelinha: 0,
  notaLinha: 0,
  notaLargura: "padrao",
  notaPapel: "desligado",
  notaMargem: "normal",
  canvas: {},
  visualizacoes: [],
  visualizacoesIniciadas: false,
};

export function lerPreferenciasAplicativo(): PreferenciasAplicativo {
  try {
    const salvo = JSON.parse(localStorage.getItem(CHAVE_PREFERENCIAS_APLICATIVO) ?? "null");
    return salvo && typeof salvo === "object" ? { ...PADRAO_PREFERENCIAS_APLICATIVO, ...salvo } : { ...PADRAO_PREFERENCIAS_APLICATIVO };
  } catch { return { ...PADRAO_PREFERENCIAS_APLICATIVO }; }
}

export function aplicarPreferenciasAplicativo(preferencias = lerPreferenciasAplicativo()) {
  document.documentElement.lang = preferencias.idioma;
  if (document.body) {
    document.body.lang = preferencias.idiomaCorretor;
    document.body.spellcheck = preferencias.corretorOrtografico;
  }
  const raiz = document.documentElement;
  const alto = preferencias.altoContraste === "ligado" || (preferencias.altoContraste === "sistema" && !!window.matchMedia?.("(prefers-contrast: more)").matches);
  if (alto) raiz.setAttribute("data-contraste", "alto"); else raiz.removeAttribute("data-contraste");
  // Tamanho da interface: o Tailwind mede em rem, então escalar a raiz escala texto, espaços e alvos de toque juntos.
  raiz.style.fontSize = preferencias.escalaInterface === 100 ? "" : `${preferencias.escalaInterface}%`;
  const movimento = preferencias.reduzirMovimento === "ligado" || (preferencias.reduzirMovimento === "sistema" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  if (movimento) raiz.setAttribute("data-reduzir-movimento", "true"); else raiz.removeAttribute("data-reduzir-movimento");
  if (preferencias.numerarTitulos) raiz.setAttribute("data-numerar-titulos", "true"); else raiz.removeAttribute("data-numerar-titulos");
  if (preferencias.notaLetraInicial) raiz.setAttribute("data-letra-inicial", "true"); else raiz.removeAttribute("data-letra-inicial");
}

export function salvarPreferenciasAplicativo(preferencias: PreferenciasAplicativo) {
  try { localStorage.setItem(CHAVE_PREFERENCIAS_APLICATIVO, JSON.stringify(preferencias)); } catch { /* dispositivo sem armazenamento persistente */ }
  aplicarPreferenciasAplicativo(preferencias);
  window.dispatchEvent(new CustomEvent("ecos:preferencias-aplicativo", { detail: preferencias }));
}

