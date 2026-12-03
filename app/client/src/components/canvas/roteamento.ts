import { ladosDaLigacao, pontoDaPorta, type Lado } from "./geometria";
import type { Ponto, Retangulo } from "./tipos";

/**
 * Roteamento das ligações em "circuito" (puro, roda num Worker): as linhas correm por trilhas nos vãos entre os
 * cartões — nunca por cima deles — e ligações que seguem o mesmo trajeto se juntam num tronco (mais grosso, pela
 * quantidade) que se desmembra quando os destinos se separam.
 *
 * Como: a mesa vira uma grade fina; células dentro de cartão (com folga) são parede. Cada ligação é um A* com custo
 * de curva (poucas dobras) e desconto em células já usadas por outra ligação na mesma direção (é isso que forma os
 * troncos). Ligações são roteadas agrupadas por destino, as mais longas primeiro, para os troncos nascerem cedo.
 */

export interface PedidoRota {
  chave: string;
  /** Tipo da aresta (cor do trecho). */
  tipo: string;
  a: Retangulo;
  b: Retangulo;
  /** Agrupa por destino (ligações para o mesmo cartão viram tronco). */
  destino: string;
}

export interface Trecho {
  x1: number; y1: number; x2: number; y2: number;
  /** Quantas ligações passam por aqui (espessura). */
  n: number;
  tipo: string;
}

export interface ResultadoRotas {
  /** Polilinha de cada ligação (da porta de origem à de destino), em coordenadas do mundo. */
  rotas: Record<string, Ponto[]>;
  /** Trechos únicos, já mesclados (retas máximas com a mesma contagem e tipo). */
  trechos: Trecho[];
}

const MAX_CELULAS = 3_000_000;
const MAX_EXPANSOES = 120_000;
const FOLGA = 4; // px do cartão até a trilha mais próxima
const CUSTO_PASSO = 1;
const CUSTO_COMPARTILHADO = 0.3;
const CUSTO_CURVA = 5;
const PESO_H = 0.9;

// Direções: 0 = direita, 1 = baixo, 2 = esquerda, 3 = cima.
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const DIR_DO_LADO: Record<Lado, number> = { dir: 0, baixo: 1, esq: 2, cima: 3 };

/** Fila de prioridade mínima (heap binário) sobre arrays planos — sem objetos por item. */
class Heap {
  private f: number[] = [];
  private v: number[] = [];
  get tamanho() { return this.v.length; }
  limpar() { this.f.length = 0; this.v.length = 0; }
  push(f: number, v: number) {
    const { f: F, v: V } = this;
    let i = V.length;
    F.push(f); V.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (F[p] <= f) break;
      F[i] = F[p]; V[i] = V[p]; i = p;
    }
    F[i] = f; V[i] = v;
  }
  pop(): number {
    const { f: F, v: V } = this;
    const topo = V[0];
    const uf = F.pop()!, uv = V.pop()!;
    const n = V.length;
    if (n) {
      let i = 0;
      for (;;) {
        let m = 2 * i + 1;
        if (m >= n) break;
        if (m + 1 < n && F[m + 1] < F[m]) m++;
        if (F[m] >= uf) break;
        F[i] = F[m]; V[i] = V[m]; i = m;
      }
      F[i] = uf; V[i] = uv;
    }
    return topo;
  }
}

export function rotear(cartoes: Retangulo[], pedidos: PedidoRota[], celulaBase = 12): ResultadoRotas {
  const vazio: ResultadoRotas = { rotas: {}, trechos: [] };
  if (!cartoes.length || !pedidos.length) return vazio;

  // ---- grade
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of cartoes) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
  let c = celulaBase;
  const margem = 10 * c;
  x0 -= margem; y0 -= margem; x1 += margem; y1 += margem;
  if (((x1 - x0) / c) * ((y1 - y0) / c) > MAX_CELULAS) c = Math.sqrt(((x1 - x0) * (y1 - y0)) / MAX_CELULAS);
  const W = Math.ceil((x1 - x0) / c), H = Math.ceil((y1 - y0) / c), N = W * H;
  const cx = (i: number) => x0 + (i + 0.5) * c;
  const cy = (j: number) => y0 + (j + 0.5) * c;
  const parede = new Uint8Array(N);
  for (const r of cartoes) {
    const i0 = Math.max(0, Math.ceil((r.x - FOLGA - x0) / c - 0.5)), i1 = Math.min(W - 1, Math.floor((r.x + r.w + FOLGA - x0) / c - 0.5));
    const j0 = Math.max(0, Math.ceil((r.y - FOLGA - y0) / c - 0.5)), j1 = Math.min(H - 1, Math.floor((r.y + r.h + FOLGA - y0) / c - 0.5));
    for (let j = j0; j <= j1; j++) parede.fill(1, j * W + i0, j * W + i1 + 1);
  }

  // Uso por orientação (desconto de tronco) e contagem por segmento entre células vizinhas (para desenhar).
  const usoH = new Uint16Array(N), usoV = new Uint16Array(N);
  const tipos: string[] = [];
  const tipoIdx = (t: string) => { let k = tipos.indexOf(t); if (k < 0) { tipos.push(t); k = tipos.length - 1; } return k + 1; };
  const tipoH = new Uint8Array(N), tipoV = new Uint8Array(N);

  const S = N * 4;
  const g = new Float32Array(S);
  const marca = new Uint32Array(S);
  const fechado = new Uint32Array(S);
  const anterior = new Int32Array(S);
  const heap = new Heap();
  let geracao = 0;

  const celulaDe = (p: Ponto) => {
    const i = Math.min(W - 1, Math.max(0, Math.floor((p.x - x0) / c)));
    const j = Math.min(H - 1, Math.max(0, Math.floor((p.y - y0) / c)));
    return j * W + i;
  };
  /** Primeira célula livre saindo da porta na direção dela (atravessa a folga e, se preciso, um vão estreito). */
  const saida = (p: Ponto, d: number): number => {
    let cel = celulaDe(p);
    for (let k = 0; k < 12; k++) {
      const i = cel % W, j = (cel - i) / W;
      const ni = i + DX[d], nj = j + DY[d];
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) return cel;
      cel = nj * W + ni;
      if (!parede[cel]) return cel;
    }
    return cel;
  };

  // ---- ordem: por destino; dentro dele, as mais longas primeiro (abrem o tronco).
  const ordem = [...pedidos].sort((p, q) => (p.destino < q.destino ? -1 : p.destino > q.destino ? 1 : 0)
    || (Math.abs(q.a.x - q.b.x) + Math.abs(q.a.y - q.b.y)) - (Math.abs(p.a.x - p.b.x) + Math.abs(p.a.y - p.b.y)));

  const rotas: Record<string, Ponto[]> = {};
  const extras: Trecho[] = [];

  for (const pedido of ordem) {
    const [la, lb] = ladosDaLigacao(pedido.a, pedido.b);
    const p0 = pontoDaPorta(pedido.a, la), p1 = pontoDaPorta(pedido.b, lb);
    const d0 = DIR_DO_LADO[la], d1 = DIR_DO_LADO[lb];
    const ini = saida(p0, d0), fim = saida(p1, d1);
    const fi = fim % W, fj = (fim - fi) / W;
    const h = (cel: number) => { const i = cel % W, j = (cel - i) / W; return (Math.abs(i - fi) + Math.abs(j - fj)) * PESO_H; };

    geracao++;
    heap.limpar();
    const s0 = ini * 4 + d0;
    g[s0] = 0; marca[s0] = geracao; anterior[s0] = -1;
    heap.push(h(ini), s0);
    let achado = -1, expansoes = 0;
    while (heap.tamanho && expansoes < MAX_EXPANSOES) {
      const s = heap.pop();
      if (fechado[s] === geracao) continue;
      fechado[s] = geracao;
      expansoes++;
      const cel = s >> 2, d = s & 3;
      if (cel === fim) { achado = s; break; }
      const i = cel % W, j = (cel - i) / W;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === ((d + 2) & 3)) continue;
        const ni = i + DX[nd], nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nc = nj * W + ni;
        if (parede[nc] && nc !== fim) continue;
        const horizontal = nd === 0 || nd === 2;
        const seg = horizontal ? Math.min(cel, nc) : Math.min(cel, nc);
        const compart = horizontal ? usoH[seg] : usoV[seg];
        const custo = (compart ? CUSTO_COMPARTILHADO : CUSTO_PASSO) + (nd !== d ? CUSTO_CURVA : 0);
        const ns = nc * 4 + nd;
        const ng = g[s] + custo;
        if (marca[ns] === geracao && ng >= g[ns]) continue;
        marca[ns] = geracao; g[ns] = ng; anterior[ns] = s;
        heap.push(ng + h(nc), ns);
      }
    }

    if (achado < 0) {
      // Sem caminho (mesa entupida ou longe demais): cai na linha em L simples, sem tronco.
      const meio = { x: (p0.x + p1.x) / 2, y: p0.y };
      rotas[pedido.chave] = [p0, meio, { x: meio.x, y: p1.y }, p1];
      extras.push({ x1: p0.x, y1: p0.y, x2: meio.x, y2: p0.y, n: 1, tipo: pedido.tipo }, { x1: meio.x, y1: p0.y, x2: meio.x, y2: p1.y, n: 1, tipo: pedido.tipo }, { x1: meio.x, y1: p1.y, x2: p1.x, y2: p1.y, n: 1, tipo: pedido.tipo });
      continue;
    }

    // Reconstrói as células e marca o uso.
    const celulas: number[] = [];
    for (let s = achado; s >= 0; s = anterior[s]) celulas.push(s >> 2);
    celulas.reverse();
    const ti = tipoIdx(pedido.tipo);
    for (let k = 1; k < celulas.length; k++) {
      const a = celulas[k - 1], b = celulas[k];
      const seg = Math.min(a, b);
      if (Math.abs(a - b) === 1) { usoH[seg]++; if (!tipoH[seg]) tipoH[seg] = ti; }
      else { usoV[seg]++; if (!tipoV[seg]) tipoV[seg] = ti; }
    }
    // Polilinha: porta → (alinha no eixo da porta) → cantos → (alinha) → porta.
    const centro = (cel: number) => { const i = cel % W; return { x: cx(i), y: cy((cel - i) / W) }; };
    const pts: Ponto[] = [p0];
    const primeiro = centro(celulas[0]);
    pts.push(d0 === 0 || d0 === 2 ? { x: primeiro.x, y: p0.y } : { x: p0.x, y: primeiro.y });
    for (let k = 0; k < celulas.length; k++) {
      const p = centro(celulas[k]);
      const ant = pts[pts.length - 1], antant = pts[pts.length - 2];
      // Só os cantos: descarta pontos colineares.
      if (antant && ((antant.x === ant.x && ant.x === p.x) || (antant.y === ant.y && ant.y === p.y))) pts[pts.length - 1] = p;
      else pts.push(p);
    }
    const ultimo = centro(celulas[celulas.length - 1]);
    pts.push(d1 === 0 || d1 === 2 ? { x: ultimo.x, y: p1.y } : { x: p1.x, y: ultimo.y });
    pts.push(p1);
    rotas[pedido.chave] = pts;
    // Ponta de saída e de chegada (fora da grade compartilhada): trecho próprio, fino.
    extras.push({ x1: p0.x, y1: p0.y, x2: pts[1].x, y2: pts[1].y, n: 1, tipo: pedido.tipo });
    extras.push({ x1: pts[1].x, y1: pts[1].y, x2: primeiro.x, y2: primeiro.y, n: 1, tipo: pedido.tipo });
    const pen = pts[pts.length - 2];
    extras.push({ x1: ultimo.x, y1: ultimo.y, x2: pen.x, y2: pen.y, n: 1, tipo: pedido.tipo });
    extras.push({ x1: pen.x, y1: pen.y, x2: p1.x, y2: p1.y, n: 1, tipo: pedido.tipo });
  }

  // ---- trechos mesclados: retas máximas com a mesma contagem e o mesmo tipo.
  const trechos: Trecho[] = [];
  for (let j = 0; j < H; j++) {
    let i = 0;
    while (i < W - 1) {
      const k = j * W + i;
      const n = usoH[k];
      if (!n) { i++; continue; }
      const t = tipoH[k];
      let e = i + 1;
      while (e < W - 1 && usoH[j * W + e] === n && tipoH[j * W + e] === t) e++;
      trechos.push({ x1: cx(i), y1: cy(j), x2: cx(e), y2: cy(j), n, tipo: tipos[t - 1] });
      i = e;
    }
  }
  for (let i = 0; i < W; i++) {
    let j = 0;
    while (j < H - 1) {
      const k = j * W + i;
      const n = usoV[k];
      if (!n) { j++; continue; }
      const t = tipoV[k];
      let e = j + 1;
      while (e < H - 1 && usoV[e * W + i] === n && tipoV[e * W + i] === t) e++;
      trechos.push({ x1: cx(i), y1: cy(j), x2: cx(i), y2: cy(e), n, tipo: tipos[t - 1] });
      j = e;
    }
  }
  for (const t of extras) if (t.x1 !== t.x2 || t.y1 !== t.y2) trechos.push(t);
  return { rotas, trechos };
}
