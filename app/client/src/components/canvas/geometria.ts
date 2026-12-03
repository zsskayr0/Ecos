import type { ArestaCanvas, DensidadeCartao, EstiloLinha, NoCanvas, Ponto, Retangulo, Tamanho } from "./tipos";

/** Funções puras de geometria do Canvas (sem DOM): testáveis e usadas pelo desenho e pela entrada. */

export const TAMANHO_CARTAO: Record<DensidadeCartao, Tamanho> = {
  compacto: { w: 196, h: 52 },
  completo: { w: 232, h: 84 },
};
const TAMANHO_TAG: Tamanho = { w: 156, h: 38 };

export function tamanhoDo(no: Pick<NoCanvas, "tipo">, densidade: DensidadeCartao): Tamanho {
  return no.tipo === "tag" ? TAMANHO_TAG : TAMANHO_CARTAO[densidade];
}

/** Desacelera forte no fim — a curva da casa (`cubic-bezier(.22,1,.36,1)`), aproximada para JS. */
export function suavizar(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - c, 4);
}

/**
 * Brilho do halo (0..1) pela quantidade de conexões, em escala logarítmica: o primeiro link já acende, e um item com
 * 200 links não apaga todos os outros. `grauMax` 0 → tudo apagado.
 */
export function brilhoPorGrau(grau: number, grauMax: number): number {
  if (grau <= 0 || grauMax <= 0) return 0;
  return Math.min(1, Math.log2(1 + grau) / Math.log2(1 + Math.max(grauMax, 1)));
}

export function grauDosNos(nos: NoCanvas[], arestas: ArestaCanvas[]): Map<string, number> {
  const grau = new Map<string, number>(nos.map((n) => [n.id, 0]));
  for (const a of arestas) {
    if (a.origem === a.destino || !grau.has(a.origem) || !grau.has(a.destino)) continue;
    grau.set(a.origem, grau.get(a.origem)! + 1);
    grau.set(a.destino, grau.get(a.destino)! + 1);
  }
  return grau;
}

export function intersecta(a: Retangulo, b: Retangulo): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function contem(r: Retangulo, p: Ponto): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

export function expandir(r: Retangulo, m: number): Retangulo {
  return { x: r.x - m, y: r.y - m, w: r.w + m * 2, h: r.h + m * 2 };
}

export function uniao(rs: Retangulo[]): Retangulo | null {
  if (!rs.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rs) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export type Lado = "esq" | "dir" | "cima" | "baixo";

/** Ponto da porta no meio de cada lado do cartão. */
export function pontoDaPorta(r: Retangulo, lado: Lado): Ponto {
  switch (lado) {
    case "esq": return { x: r.x, y: r.y + r.h / 2 };
    case "dir": return { x: r.x + r.w, y: r.y + r.h / 2 };
    case "cima": return { x: r.x + r.w / 2, y: r.y };
    case "baixo": return { x: r.x + r.w / 2, y: r.y + r.h };
  }
}

/**
 * Lados de saída/chegada de uma ligação: horizontais quando os cartões estão mais lado a lado do que empilhados
 * (com folga, para a linha não ficar trocando de lado a cada pixel), verticais quando um está bem acima do outro.
 */
export function ladosDaLigacao(a: Retangulo, b: Retangulo): [Lado, Lado] {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const dx = cb.x - ca.x, dy = cb.y - ca.y;
  const folgaX = (a.w + b.w) / 2;
  if (Math.abs(dx) >= folgaX * 0.6 || Math.abs(dy) < (a.h + b.h) / 2) return dx >= 0 ? ["dir", "esq"] : ["esq", "dir"];
  return dy >= 0 ? ["baixo", "cima"] : ["cima", "baixo"];
}

const DIRECAO: Record<Lado, Ponto> = { esq: { x: -1, y: 0 }, dir: { x: 1, y: 0 }, cima: { x: 0, y: -1 }, baixo: { x: 0, y: 1 } };

/** Comandos de caminho num formato neutro: o desenho no canvas e os testes usam o mesmo. */
export type Comando =
  | { c: "M"; x: number; y: number }
  | { c: "L"; x: number; y: number }
  | { c: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: "Q"; x1: number; y1: number; x: number; y: number };

/**
 * Caminho de uma ligação entre dois pontos de porta.
 * - curva: Bézier com alças na direção de cada porta (refs 3–5).
 * - circuito: segmentos ortogonais com cantos arredondados, estilo placa de circuito (refs 1–2).
 * - reta: linha direta.
 */
export function caminhoLigacao(p0: Ponto, lado0: Lado, p1: Ponto, lado1: Lado, estilo: EstiloLinha): Comando[] {
  if (estilo === "reta") return [{ c: "M", x: p0.x, y: p0.y }, { c: "L", x: p1.x, y: p1.y }];
  const d0 = DIRECAO[lado0], d1 = DIRECAO[lado1];
  const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (estilo === "curva") {
    const alca = Math.max(36, Math.min(220, dist * 0.42));
    return [
      { c: "M", x: p0.x, y: p0.y },
      { c: "C", x1: p0.x + d0.x * alca, y1: p0.y + d0.y * alca, x2: p1.x + d1.x * alca, y2: p1.y + d1.y * alca, x: p1.x, y: p1.y },
    ];
  }
  // Circuito: sai da porta, dobra no meio do caminho e chega pela outra porta.
  const horizontal = d0.x !== 0;
  const r = Math.max(0, Math.min(14, Math.abs(p1.x - p0.x) / 2, Math.abs(p1.y - p0.y) / 2));
  if (horizontal) {
    const mx = (p0.x + p1.x) / 2;
    const sx0 = Math.sign(mx - p0.x) || 1, sy = Math.sign(p1.y - p0.y) || 1, sx1 = Math.sign(p1.x - mx) || 1;
    if (r < 1) return [{ c: "M", x: p0.x, y: p0.y }, { c: "L", x: mx, y: p0.y }, { c: "L", x: mx, y: p1.y }, { c: "L", x: p1.x, y: p1.y }];
    return [
      { c: "M", x: p0.x, y: p0.y },
      { c: "L", x: mx - sx0 * r, y: p0.y },
      { c: "Q", x1: mx, y1: p0.y, x: mx, y: p0.y + sy * r },
      { c: "L", x: mx, y: p1.y - sy * r },
      { c: "Q", x1: mx, y1: p1.y, x: mx + sx1 * r, y: p1.y },
      { c: "L", x: p1.x, y: p1.y },
    ];
  }
  const my = (p0.y + p1.y) / 2;
  const sy0 = Math.sign(my - p0.y) || 1, sx = Math.sign(p1.x - p0.x) || 1, sy1 = Math.sign(p1.y - my) || 1;
  if (r < 1) return [{ c: "M", x: p0.x, y: p0.y }, { c: "L", x: p0.x, y: my }, { c: "L", x: p1.x, y: my }, { c: "L", x: p1.x, y: p1.y }];
  return [
    { c: "M", x: p0.x, y: p0.y },
    { c: "L", x: p0.x, y: my - sy0 * r },
    { c: "Q", x1: p0.x, y1: my, x: p0.x + sx * r, y: my },
    { c: "L", x: p1.x - sx * r, y: my },
    { c: "Q", x1: p1.x, y1: my, x: p1.x, y: my + sy1 * r },
    { c: "L", x: p1.x, y: p1.y },
  ];
}

/** Ponto em t (0..1) ao longo do caminho — usado pelas partículas de fluxo e pela linha "se desenhando". */
export function pontoNoCaminho(cmds: Comando[], t: number): Ponto {
  const segs: { a: Ponto; cmd: Comando; len: number }[] = [];
  let atual: Ponto = { x: 0, y: 0 };
  let total = 0;
  for (const cmd of cmds) {
    if (cmd.c === "M") { atual = { x: cmd.x, y: cmd.y }; continue; }
    const len = Math.hypot(cmd.x - atual.x, cmd.y - atual.y) || 0.0001;
    segs.push({ a: atual, cmd, len });
    total += len;
    atual = { x: cmd.x, y: cmd.y };
  }
  if (!segs.length) return atual;
  let alvo = Math.min(1, Math.max(0, t)) * total;
  for (const s of segs) {
    if (alvo > s.len) { alvo -= s.len; continue; }
    const u = alvo / s.len;
    const { a, cmd } = s;
    if (cmd.c === "L" || cmd.c === "M") return { x: a.x + (cmd.x - a.x) * u, y: a.y + (cmd.y - a.y) * u };
    if (cmd.c === "Q") {
      const m = 1 - u;
      return { x: m * m * a.x + 2 * m * u * cmd.x1 + u * u * cmd.x, y: m * m * a.y + 2 * m * u * cmd.y1 + u * u * cmd.y };
    }
    const m = 1 - u;
    return {
      x: m * m * m * a.x + 3 * m * m * u * cmd.x1 + 3 * m * u * u * cmd.x2 + u * u * u * cmd.x,
      y: m * m * m * a.y + 3 * m * m * u * cmd.y1 + 3 * m * u * u * cmd.y2 + u * u * u * cmd.y,
    };
  }
  return atual;
}

/** Distância de um ponto ao caminho (amostrado) — para clicar/passar o mouse numa linha. */
export function distanciaAoCaminho(cmds: Comando[], p: Ponto, amostras = 24): number {
  let melhor = Infinity;
  let ant = pontoNoCaminho(cmds, 0);
  for (let i = 1; i <= amostras; i++) {
    const q = pontoNoCaminho(cmds, i / amostras);
    melhor = Math.min(melhor, distanciaSegmento(p, ant, q));
    ant = q;
  }
  return melhor;
}

function distanciaSegmento(p: Ponto, a: Ponto, b: Ponto): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
