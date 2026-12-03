/**
 * Tipos do Canvas: o motor só conhece estes formatos. Quem usa (tela /canvas, listas, explorador, futura tela de
 * Conexões) converte os próprios dados para cá — por isso nada aqui depende da API.
 */

/** `link` = link externo (URL citada no corpo; `caminho` guarda a URL). */
export type TipoNoCanvas = "nota" | "tarefa" | "evento" | "tag" | "arquivo" | "link";
export type TipoArestaCanvas = "wikilink" | "evento_nota" | "evento_tarefa" | "tag" | "anexo";

export interface NoCanvas {
  id: string;
  tipo: TipoNoCanvas;
  titulo: string;
  /** `pessoal` | `equipe:<id>`; tag não tem. */
  espaco: string | null;
  nomeEspaco?: string;
  /** Nome da moldura da raiz (`pasta` = ""), quando ela não é a raiz do espaço (ex.: pasta aberta no explorador). */
  nomeRaiz?: string;
  /** Pastas a partir da raiz do espaço (`Trabalho/Projetos`); `""` = raiz; `null` = fora da árvore (tag, evento). */
  pasta: string | null;
  status?: string | null;
  atualizadoEm?: string | null;
  /** Só arquivo: caminho dentro do espaço (o que liga e abre). */
  caminho?: string | null;
  /** Linha secundária do cartão completo (extensão do arquivo, data, etc.). */
  detalhe?: string | null;
}

export interface ArestaCanvas {
  origem: string;
  destino: string;
  tipo: TipoArestaCanvas;
}

/** livre = sem molduras; grupo = 1ª camada de pastas; subgrupo = todas as camadas, aninhadas. */
export type ModoAgrupamento = "livre" | "grupo" | "subgrupo";
export type EstiloLinha = "curva" | "circuito" | "reta";
export type DensidadeCartao = "compacto" | "completo";

export interface Ponto { x: number; y: number }
export interface Retangulo { x: number; y: number; w: number; h: number }
export interface Tamanho { w: number; h: number }

export interface Grupo {
  /** `espaco|caminho` (caminho vazio = raiz do espaço; `#tags` e `#eventos` são grupos especiais). */
  chave: string;
  titulo: string;
  espaco: string;
  caminho: string;
  /** 0 = 1ª camada. */
  nivel: number;
  pai: string | null;
  ret: Retangulo;
  /** Canto de referência das posições salvas dentro dela (difere de `ret` quando a moldura cresceu para cima/esquerda). */
  origem?: Ponto;
}

export interface ResultadoLayout {
  /** Canto superior esquerdo de cada cartão, em coordenadas do mundo. */
  pos: Map<string, Ponto>;
  grupos: Grupo[];
}
