import { describe, expect, it } from "vitest";

import { rotear, type PedidoRota } from "./roteamento";
import type { Ponto, Retangulo } from "./tipos";

const ret = (x: number, y: number, w = 200, h = 50): Retangulo => ({ x, y, w, h });

/** Algum ponto do segmento a→b (amostrado) cai DENTRO do retângulo (sem tocar a borda)? */
function cruza(a: Ponto, b: Ponto, r: Retangulo): boolean {
  for (let t = 0; t <= 1; t += 0.02) {
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
    if (x > r.x + 1 && x < r.x + r.w - 1 && y > r.y + 1 && y < r.y + r.h - 1) return true;
  }
  return false;
}

describe("roteamento em circuito", () => {
  // Grade 4×3 de cartões com vãos de 40 × 32, como no layout agrupado.
  const cartoes: Retangulo[] = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) cartoes.push(ret(i * 240, j * 82));
  const id = (i: number) => `c${i}`;

  it("nenhuma rota passa por dentro de um cartão que não é a origem nem o destino", () => {
    const pedidos: PedidoRota[] = [
      { chave: "a", tipo: "wikilink", a: cartoes[0], b: cartoes[11], destino: id(11) },
      { chave: "b", tipo: "wikilink", a: cartoes[8], b: cartoes[3], destino: id(3) },
      { chave: "c", tipo: "tag", a: cartoes[1], b: cartoes[9], destino: id(9) },
    ];
    const r = rotear(cartoes, pedidos);
    for (const p of pedidos) {
      const pts = r.rotas[p.chave];
      expect(pts.length).toBeGreaterThan(2);
      for (let k = 1; k < pts.length; k++) {
        // ortogonal
        expect(pts[k].x === pts[k - 1].x || pts[k].y === pts[k - 1].y).toBe(true);
        for (const c of cartoes) if (c !== p.a && c !== p.b) expect(cruza(pts[k - 1], pts[k], c)).toBe(false);
      }
    }
  });

  it("ligações para o mesmo destino viram um tronco (trecho com contagem > 1)", () => {
    const pedidos: PedidoRota[] = [0, 4, 8].map((i) => ({ chave: `p${i}`, tipo: "wikilink", a: cartoes[i], b: cartoes[7], destino: id(7) }));
    const r = rotear(cartoes, pedidos);
    expect(Math.max(...r.trechos.map((t) => t.n))).toBeGreaterThanOrEqual(2);
  });

  it("é determinístico", () => {
    const pedidos: PedidoRota[] = [{ chave: "a", tipo: "wikilink", a: cartoes[0], b: cartoes[10], destino: id(10) }];
    expect(rotear(cartoes, pedidos)).toEqual(rotear(cartoes, pedidos));
  });

  it("aguenta uma mesa grande em tempo razoável", () => {
    const muitos: Retangulo[] = [];
    for (let j = 0; j < 30; j++) for (let i = 0; i < 40; i++) muitos.push(ret(i * 240, j * 82));
    const pedidos: PedidoRota[] = Array.from({ length: 1500 }, (_, k) => {
      const a = (k * 37) % muitos.length, b = (k * 101 + 7) % muitos.length;
      return { chave: `k${k}`, tipo: "wikilink", a: muitos[a], b: muitos[b === a ? (b + 1) % muitos.length : b], destino: `c${b}` };
    });
    const t0 = performance.now();
    const r = rotear(muitos, pedidos);
    const t = performance.now() - t0;
    expect(Object.keys(r.rotas).length).toBe(1500);
    // Quase todas roteadas de verdade (a reserva em L tem exatamente 4 pontos e cruza cartões).
    const viaGrade = Object.values(r.rotas).filter((pts) => pts.length !== 4 || pts[1].y !== pts[0].y || pts[2].x !== pts[1].x).length;
    expect(viaGrade / 1500).toBeGreaterThan(0.95);
    expect(t).toBeLessThan(15000);
    console.log(`roteamento 1200 cartões / 1500 ligações: ${Math.round(t)} ms, ${r.trechos.length} trechos`);
  });
});
