import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";

import { tamanhoDo } from "./geometria";
import type { ArestaCanvas, DensidadeCartao, Grupo, ModoAgrupamento, NoCanvas, Ponto, ResultadoLayout } from "./tipos";

/**
 * Layout do Canvas (puro, sem DOM).
 *
 * Posições salvas (`salvas`) seguem a regra: cartão dentro de moldura → relativo ao canto da moldura; moldura de
 * subgrupo → relativo à moldura pai; moldura de 1ª camada e cartão no modo livre → absoluto. Assim cada arranjo manual
 * sobrevive quando a pessoa liga/desliga o agrupamento, e mover uma moldura leva o conteúdo junto.
 */

export const PAD = 20;
export const CABECALHO = 44;
const GAP_X = 40;
const GAP_Y = 32;
const GAP_GRUPO = 44;
const GAP_TOPO = 96;

/** Chave de posição salva de uma moldura (o id do cartão é a chave dele). */
export const chaveSalvaGrupo = (chaveGrupo: string) => `g:${chaveGrupo}`;

export const GRUPO_TAGS = "#tags";
export const GRUPO_EVENTOS = "#eventos";

/** Segmentos de pasta que definem a moldura de um nó em cada modo; `[]` = raiz do espaço. */
export function segmentosDoGrupo(no: NoCanvas, modo: ModoAgrupamento): string[] {
  if (no.tipo === "tag") return [GRUPO_TAGS];
  if (no.tipo === "evento" || no.pasta === null) return [GRUPO_EVENTOS];
  const partes = no.pasta.split("/").filter(Boolean);
  return modo === "grupo" ? partes.slice(0, 1) : partes;
}

export function chaveGrupo(espaco: string, caminho: string) {
  return `${espaco}|${caminho}`;
}

/** Moldura dona do cartão no modo (a mais interna); `null` no modo livre. Mesma regra de `montarArvore`. */
export function grupoDono(no: NoCanvas, modo: ModoAgrupamento): string | null {
  if (modo === "livre") return null;
  return chaveGrupo(no.tipo === "tag" ? "*" : no.espaco ?? "pessoal", segmentosDoGrupo(no, modo).join("/"));
}

interface NoArvore {
  chave: string;
  titulo: string;
  espaco: string;
  caminho: string;
  nivel: number;
  pai: string | null;
  itens: NoCanvas[];
  filhos: Map<string, NoArvore>;
  /** Medidas calculadas: tamanho da moldura e posições relativas do conteúdo. */
  w: number;
  h: number;
  /** Quanto a moldura cresceu para cima/esquerda para conter um cartão solto antes do canto (posição salva negativa). */
  desloc: Ponto;
  relItens: Map<string, Ponto>;
  relFilhos: Map<string, Ponto>;
}

function tituloDoGrupo(caminho: string, nomeEspaco: string | undefined, variosEspacos: boolean): string {
  const base = caminho === GRUPO_TAGS ? "Tags" : caminho === GRUPO_EVENTOS ? "Eventos" : caminho === "" ? "Raiz" : caminho.split("/").pop()!;
  return variosEspacos && nomeEspaco ? `${nomeEspaco} · ${base}` : base;
}

function montarArvore(nos: NoCanvas[], modo: ModoAgrupamento): Map<string, NoArvore> {
  const espacos = new Set(nos.map((n) => n.espaco ?? "pessoal"));
  const varios = espacos.size > 1;
  const topo = new Map<string, NoArvore>();
  const novo = (espaco: string, caminho: string, nivel: number, pai: string | null, nomeEspaco?: string): NoArvore => ({
    chave: chaveGrupo(espaco, caminho), titulo: tituloDoGrupo(caminho, nomeEspaco, varios && nivel === 0), espaco, caminho, nivel, pai,
    itens: [], filhos: new Map(), w: 0, h: 0, desloc: { x: 0, y: 0 }, relItens: new Map(), relFilhos: new Map(),
  });
  for (const no of nos) {
    const espaco = no.tipo === "tag" ? "*" : no.espaco ?? "pessoal";
    const segs = segmentosDoGrupo(no, modo);
    const primeiro = segs[0] ?? "";
    const chaveTopo = chaveGrupo(espaco, primeiro);
    let atual: NoArvore | undefined = topo.get(chaveTopo);
    if (!atual) {
      atual = novo(espaco, primeiro, 0, null, no.tipo === "tag" ? undefined : no.nomeEspaco);
      if (primeiro === "" && no.nomeRaiz) atual.titulo = no.nomeRaiz;
      topo.set(chaveTopo, atual);
    }
    for (let i = 1; i < segs.length; i++) {
      const caminho = segs.slice(0, i + 1).join("/");
      let filho: NoArvore | undefined = atual.filhos.get(caminho);
      if (!filho) { filho = novo(espaco, caminho, i, atual.chave); atual.filhos.set(caminho, filho); }
      atual = filho;
    }
    atual.itens.push(no);
  }
  return topo;
}

/** Empacota retângulos em prateleiras até `larguraAlvo`; devolve posições (relativas) e a caixa total. */
function prateleiras(tamanhos: { w: number; h: number }[], larguraAlvo: number, gap: number): { pos: Ponto[]; w: number; h: number } {
  const pos: Ponto[] = [];
  let x = 0, y = 0, alturaLinha = 0, w = 0;
  for (const t of tamanhos) {
    if (x > 0 && x + t.w > larguraAlvo) { x = 0; y += alturaLinha + gap; alturaLinha = 0; }
    pos.push({ x, y });
    x += t.w + gap;
    w = Math.max(w, x - gap);
    alturaLinha = Math.max(alturaLinha, t.h);
  }
  return { pos, w, h: tamanhos.length ? y + alturaLinha : 0 };
}

function ordenarItens(itens: NoCanvas[]): NoCanvas[] {
  const ordemTipo: Record<string, number> = { nota: 0, tarefa: 1, arquivo: 2, evento: 3, tag: 4 };
  return [...itens].sort((a, b) => (ordemTipo[a.tipo] - ordemTipo[b.tipo]) || a.titulo.localeCompare(b.titulo, "pt-BR", { sensitivity: "base" }));
}

function medir(g: NoArvore, densidade: DensidadeCartao, salvas: Map<string, Ponto>) {
  for (const f of g.filhos.values()) medir(f, densidade, salvas);
  const itens = ordenarItens(g.itens);
  // Grade dos cartões: proporção ~16:10, nunca mais larga que 6 colunas.
  const cel = itens.length ? tamanhoDo(itens[0], densidade) : { w: 0, h: 0 };
  const colunas = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(itens.length * 1.1))));
  let largura = 0, altura = 0;
  itens.forEach((it, i) => {
    const t = tamanhoDo(it, densidade);
    const auto = { x: PAD + (i % colunas) * (cel.w + GAP_X), y: CABECALHO + Math.floor(i / colunas) * (cel.h + GAP_Y) };
    const salva = salvas.get(it.id);
    const p = salva ?? auto;
    g.relItens.set(it.id, p);
    largura = Math.max(largura, p.x + t.w);
    altura = Math.max(altura, p.y + t.h);
  });
  // Subpastas abaixo dos cartões, em prateleiras.
  const filhos = [...g.filhos.values()].sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));
  if (filhos.length) {
    const topoFilhos = itens.length ? altura + GAP_GRUPO : CABECALHO;
    const area = filhos.reduce((s, f) => s + f.w * f.h, 0);
    const alvo = Math.max(largura - PAD, Math.sqrt(area) * 1.5, ...filhos.map((f) => f.w));
    const { pos } = prateleiras(filhos, alvo, GAP_GRUPO);
    filhos.forEach((f, i) => {
      const salva = salvas.get(chaveSalvaGrupo(f.chave));
      // `p` é o canto lógico da filha (o desenhado recua `f.desloc`): fica parado quando a filha cresce para cima, para
      // nenhum cartão dela sair do lugar.
      const p = salva ?? { x: PAD + pos[i].x, y: topoFilhos + pos[i].y };
      g.relFilhos.set(f.chave, p);
      largura = Math.max(largura, p.x - f.desloc.x + f.w);
      altura = Math.max(altura, p.y - f.desloc.y + f.h);
    });
  }
  // Algo solto antes do canto (acima do cabeçalho ou à esquerda): a moldura cresce para lá em vez de empurrar o cartão.
  // As posições relativas continuam as salvas; `desloc` diz quanto o canto real da moldura recua.
  let minX = PAD, minY = CABECALHO;
  for (const p of g.relItens.values()) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); }
  for (const [chave, p] of g.relFilhos) { const f = g.filhos.get(chave.slice(chave.indexOf("|") + 1)); minX = Math.min(minX, p.x - (f?.desloc.x ?? 0)); minY = Math.min(minY, p.y - (f?.desloc.y ?? 0)); }
  g.desloc = { x: PAD - minX, y: CABECALHO - minY };
  g.w = Math.max(largura + PAD + g.desloc.x, 220);
  g.h = Math.max(altura + PAD + g.desloc.y, CABECALHO + 40);
}

/** `origem` = canto "lógico" da moldura (o das posições salvas); o canto desenhado recua `desloc`. */
function posicionar(g: NoArvore, origem: Ponto, out: ResultadoLayout) {
  out.grupos.push({ chave: g.chave, titulo: g.titulo, espaco: g.espaco, caminho: g.caminho, nivel: g.nivel, pai: g.pai, ret: { x: origem.x - g.desloc.x, y: origem.y - g.desloc.y, w: g.w, h: g.h }, origem: { ...origem } });
  for (const [id, p] of g.relItens) out.pos.set(id, { x: origem.x + p.x, y: origem.y + p.y });
  for (const f of g.filhos.values()) {
    const p = g.relFilhos.get(f.chave)!;
    posicionar(f, { x: origem.x + p.x, y: origem.y + p.y }, out);
  }
}

/** Molduras por pasta (1ª camada ou todas), cartões em grade dentro de cada uma, molduras em prateleiras. */
export function layoutAgrupado(nos: NoCanvas[], modo: Exclude<ModoAgrupamento, "livre">, densidade: DensidadeCartao, salvas: Map<string, Ponto> = new Map()): ResultadoLayout {
  const topo = [...montarArvore(nos, modo).values()];
  for (const g of topo) medir(g, densidade, salvas);
  // Ordem estável: raiz primeiro, pastas por nome, eventos e tags no fim.
  const peso = (g: NoArvore) => (g.caminho === "" ? 0 : g.caminho === GRUPO_EVENTOS ? 2 : g.caminho === GRUPO_TAGS ? 3 : 1);
  // Tags (espaço "*") e eventos sempre por último; dentro do espaço, raiz e depois pastas por nome.
  topo.sort((a, b) => (Number(a.espaco === "*") - Number(b.espaco === "*")) || (a.espaco.localeCompare(b.espaco)) || (peso(a) - peso(b)) || a.titulo.localeCompare(b.titulo, "pt-BR"));
  const area = topo.reduce((s, g) => s + g.w * g.h, 0);
  // Mesa mais larga que alta (telas são paisagem): ~16:9.
  const alvo = Math.max(Math.sqrt(area * 1.8) * 1.25, ...topo.map((g) => g.w));
  const { pos } = prateleiras(topo, alvo, GAP_TOPO);
  const out: ResultadoLayout = { pos: new Map(), grupos: [] };
  topo.forEach((g, i) => posicionar(g, salvas.get(chaveSalvaGrupo(g.chave)) ?? pos[i], out));
  return out;
}

interface NoSim extends SimulationNodeDatum { id: string }

/** Escala do espaço da simulação: colisão circular, mas os cartões são largos — esticamos x depois. */
const ESTICA_X = 2.1;

/**
 * Modo livre: força dirigida pré-aquecida (sem desenhar), com quem já tem posição salva fixo no lugar e quem é
 * novo nascendo perto dos vizinhos. Com muitos nós, menos iterações — o resultado continua legível.
 */
export function layoutLivre(nos: NoCanvas[], arestas: ArestaCanvas[], densidade: DensidadeCartao, salvas: Map<string, Ponto> = new Map()): ResultadoLayout {
  const out: ResultadoLayout = { pos: new Map(), grupos: [] };
  if (!nos.length) return out;
  const ids = new Set(nos.map((n) => n.id));
  const links = arestas.filter((a) => a.origem !== a.destino && ids.has(a.origem) && ids.has(a.destino));
  const vizinhos = new Map<string, string[]>();
  for (const a of links) {
    (vizinhos.get(a.origem) ?? vizinhos.set(a.origem, []).get(a.origem)!).push(a.destino);
    (vizinhos.get(a.destino) ?? vizinhos.set(a.destino, []).get(a.destino)!).push(a.origem);
  }
  const todosSalvos = nos.every((n) => salvas.has(n.id));
  if (todosSalvos) {
    for (const n of nos) out.pos.set(n.id, { ...salvas.get(n.id)! });
    return out;
  }
  const t = tamanhoDo({ tipo: "nota" }, densidade);
  // Sementes: salvo → fixo; novo com vizinho salvo → perto dele; resto → espiral determinística (sem aleatório).
  const sim: NoSim[] = nos.map((n, i) => {
    const s = salvas.get(n.id);
    if (s) return { id: n.id, x: (s.x + t.w / 2) / ESTICA_X, y: s.y + t.h / 2, fx: (s.x + t.w / 2) / ESTICA_X, fy: s.y + t.h / 2 };
    const viz = (vizinhos.get(n.id) ?? []).map((v) => salvas.get(v)).find(Boolean);
    const ang = i * 2.399963, r = 40 * Math.sqrt(i + 1);
    if (viz) return { id: n.id, x: (viz.x + t.w / 2) / ESTICA_X + Math.cos(ang) * 60, y: viz.y + Math.sin(ang) * 60 };
    return { id: n.id, x: Math.cos(ang) * r, y: Math.sin(ang) * r };
  });
  const iteracoes = nos.length > 2500 ? 70 : nos.length > 800 ? 140 : 260;
  const s = forceSimulation<NoSim>(sim)
    .force("link", forceLink<NoSim, SimulationLinkDatum<NoSim>>(links.map((a) => ({ source: a.origem, target: a.destino }))).id((n) => n.id).distance(110).strength(0.35))
    .force("carga", forceManyBody<NoSim>().strength(-260).distanceMax(700))
    .force("colisao", forceCollide<NoSim>().radius(Math.max(t.h, t.w / ESTICA_X) * 0.62 + 10).strength(0.9))
    .force("x", forceX<NoSim>(0).strength(0.035))
    .force("y", forceY<NoSim>(0).strength(0.05))
    .stop();
  s.tick(iteracoes);
  const porId = new Map(nos.map((n) => [n.id, n]));
  for (const n of sim) {
    const no = porId.get(n.id)!;
    const tam = tamanhoDo(no, densidade);
    out.pos.set(n.id, salvas.get(n.id) ?? { x: Math.round((n.x ?? 0) * ESTICA_X - tam.w / 2), y: Math.round((n.y ?? 0) - tam.h / 2) });
  }
  return out;
}

export function calcularLayout(
  nos: NoCanvas[], arestas: ArestaCanvas[], modo: ModoAgrupamento, densidade: DensidadeCartao, salvas?: Map<string, Ponto>,
): ResultadoLayout {
  return modo === "livre" ? layoutLivre(nos, arestas, densidade, salvas) : layoutAgrupado(nos, modo, densidade, salvas);
}

/**
 * Converte uma posição absoluta (depois de arrastar) para a forma salva do modo: relativa à moldura dona, ou absoluta
 * no modo livre / para moldura de 1ª camada.
 */
export function posicaoParaSalvar(abs: Ponto, dono: Grupo | undefined): Ponto {
  if (!dono) return { x: Math.round(abs.x), y: Math.round(abs.y) };
  const o = dono.origem ?? dono.ret;
  return { x: Math.round(abs.x - o.x), y: Math.round(abs.y - o.y) };
}

export type LadoFoco = "entrada" | "saida" | "tags" | "externos" | "outros";

/** Chaves das molduras do modo foco (não são pastas: o servidor só guarda, nunca interpreta). */
export const GRUPOS_FOCO = { entrada: "#foco|entrada", saida: "#foco|saida", tags: "#foco|tags", externos: "#foco|externos", outros: "#foco|outros" } as const;

/**
 * Modo foco, no arranjo da tela de Conexões: o item no centro, quem o menciona em colunas à esquerda, o que ele
 * menciona à direita, as tags numa faixa acima e o resto (vizinhos de vizinhos, arquivos soltos) abaixo.
 */
export function layoutFoco(nos: NoCanvas[], arestas: ArestaCanvas[], centro: string, densidade: DensidadeCartao): ResultadoLayout & { lado: Map<string, LadoFoco> } {
  const out = { pos: new Map<string, Ponto>(), grupos: [] as Grupo[], lado: new Map<string, LadoFoco>() };
  const c = nos.find((n) => n.id === centro);
  if (!c) return out;
  const entrada: NoCanvas[] = [], saida: NoCanvas[] = [], tags: NoCanvas[] = [], externos: NoCanvas[] = [], outros: NoCanvas[] = [];
  const ent = new Set(arestas.filter((a) => a.destino === centro).map((a) => a.origem));
  const sai = new Set(arestas.filter((a) => a.origem === centro).map((a) => a.destino));
  for (const n of nos) {
    if (n.id === centro) continue;
    const lista = n.tipo === "tag" ? tags : n.tipo === "link" ? externos : sai.has(n.id) ? saida : ent.has(n.id) ? entrada : outros;
    lista.push(n);
  }
  const ordem = (a: NoCanvas, b: NoCanvas) => a.titulo.localeCompare(b.titulo, "pt-BR", { numeric: true, sensitivity: "base" });
  [entrada, saida, tags, externos, outros].forEach((l) => l.sort(ordem));
  const t = tamanhoDo(c, densidade);
  const tc = t;
  const MAX_LINHAS = 10;
  const DIST = 140;
  // Centro em (0,0) (canto do cartão), um pouco maior para marcar quem é o item.
  out.pos.set(centro, { x: -tc.w / 2, y: -tc.h / 2 });
  /** Grade de colunas que cresce para fora do centro (`sentido` -1 = esquerda). */
  const colunas = (lista: NoCanvas[], sentido: 1 | -1, chave: string, titulo: string, lado: "entrada" | "saida") => {
    if (!lista.length) return;
    const linhas = Math.min(MAX_LINHAS, lista.length);
    const ncol = Math.ceil(lista.length / linhas);
    const altura = linhas * (t.h + GAP_Y) - GAP_Y;
    const largura = ncol * (t.w + GAP_X) - GAP_X;
    const x0 = sentido === 1 ? tc.w / 2 + DIST : -tc.w / 2 - DIST - largura;
    const y0 = -altura / 2;
    lista.forEach((n, i) => {
      const col = Math.floor(i / linhas), lin = i % linhas;
      // A coluna mais perto do centro é a primeira.
      const cx = sentido === 1 ? col : ncol - 1 - col;
      out.pos.set(n.id, { x: x0 + cx * (t.w + GAP_X), y: y0 + lin * (t.h + GAP_Y) });
      out.lado.set(n.id, lado);
    });
    out.grupos.push({ chave, titulo, espaco: "*", caminho: chave, nivel: 0, pai: null, ret: { x: x0 - PAD, y: y0 - CABECALHO, w: largura + PAD * 2, h: altura + CABECALHO + PAD } });
  };
  colunas(entrada, -1, GRUPOS_FOCO.entrada, `Mencionada em · ${entrada.length}`, "entrada");
  colunas(saida, 1, GRUPOS_FOCO.saida, `Menciona · ${saida.length}`, "saida");
  let fundo = tc.h / 2 + DIST;
  const faixa = (lista: NoCanvas[], acima: boolean, chave: string, titulo: string, lado: "tags" | "externos" | "outros") => {
    if (!lista.length) return;
    const tt = tamanhoDo(lista[0], densidade);
    const porLinha = Math.min(lista.length, Math.max(3, Math.ceil(Math.sqrt(lista.length * 3))));
    const nlin = Math.ceil(lista.length / porLinha);
    const largura = porLinha * (tt.w + GAP_X) - GAP_X, altura = nlin * (tt.h + GAP_Y) - GAP_Y;
    const x0 = -largura / 2;
    const y0 = acima ? -tc.h / 2 - DIST - altura : fundo;
    if (!acima) fundo = y0 + altura + CABECALHO + GAP_TOPO;
    lista.forEach((n, i) => {
      out.pos.set(n.id, { x: x0 + (i % porLinha) * (tt.w + GAP_X), y: y0 + Math.floor(i / porLinha) * (tt.h + GAP_Y) });
      out.lado.set(n.id, lado);
    });
    out.grupos.push({ chave, titulo, espaco: "*", caminho: chave, nivel: 1, pai: null, ret: { x: x0 - PAD, y: y0 - CABECALHO, w: largura + PAD * 2, h: altura + CABECALHO + PAD } });
  };
  faixa(tags, true, GRUPOS_FOCO.tags, `Tags · ${tags.length}`, "tags");
  faixa(externos, false, GRUPOS_FOCO.externos, `Links externos · ${externos.length}`, "externos");
  faixa(outros, false, GRUPOS_FOCO.outros, `Mais longe · ${outros.length}`, "outros");
  return out;
}
