import { describe, expect, it } from "vitest";

import { brilhoPorGrau, caminhoLigacao, grauDosNos, ladosDaLigacao, pontoNoCaminho, tamanhoDo } from "./geometria";
import { IndiceEspacial } from "./indice-espacial";
import { CABECALHO, PAD, calcularLayout, chaveGrupo, chaveSalvaGrupo, grupoDono, layoutAgrupado, layoutLivre, posicaoParaSalvar } from "./layout";
import type { NoCanvas } from "./tipos";

const no = (id: string, pasta: string | null, tipo: NoCanvas["tipo"] = "nota", espaco = "pessoal"): NoCanvas => ({ id, tipo, titulo: id, espaco, pasta });
const sobrepoe = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe("brilho por grau", () => {
  it("é 0 sem conexão, cresce em log e satura em 1 no máximo", () => {
    expect(brilhoPorGrau(0, 10)).toBe(0);
    expect(brilhoPorGrau(10, 10)).toBe(1);
    const um = brilhoPorGrau(1, 100), dez = brilhoPorGrau(10, 100);
    expect(um).toBeGreaterThan(0.1);
    expect(dez).toBeGreaterThan(um);
    expect(dez).toBeLessThan(1);
  });
  it("conta grau ignorando autoaresta e nó inexistente", () => {
    const g = grauDosNos([no("a", ""), no("b", "")], [{ origem: "a", destino: "b", tipo: "wikilink" }, { origem: "a", destino: "a", tipo: "wikilink" }, { origem: "a", destino: "z", tipo: "wikilink" }]);
    expect(g.get("a")).toBe(1);
    expect(g.get("b")).toBe(1);
  });
});

describe("caminho da ligação", () => {
  const a = { x: 0, y: 0, w: 200, h: 50 }, b = { x: 400, y: 30, w: 200, h: 50 };
  it("sai pela direita e chega pela esquerda quando lado a lado", () => {
    expect(ladosDaLigacao(a, b)).toEqual(["dir", "esq"]);
    expect(ladosDaLigacao(b, a)).toEqual(["esq", "dir"]);
  });
  it("vertical quando um está bem acima do outro", () => {
    expect(ladosDaLigacao(a, { x: 10, y: 300, w: 200, h: 50 })).toEqual(["baixo", "cima"]);
  });
  for (const estilo of ["curva", "circuito", "reta"] as const) {
    it(`${estilo}: começa e termina nas portas`, () => {
      const cmds = caminhoLigacao({ x: 200, y: 25 }, "dir", { x: 400, y: 55 }, "esq", estilo);
      const ini = pontoNoCaminho(cmds, 0), fim = pontoNoCaminho(cmds, 1);
      expect(ini.x).toBeCloseTo(200); expect(ini.y).toBeCloseTo(25);
      expect(fim.x).toBeCloseTo(400); expect(fim.y).toBeCloseTo(55);
    });
  }
  it("circuito só usa segmentos ortogonais (fora das curvinhas)", () => {
    const cmds = caminhoLigacao({ x: 0, y: 0 }, "dir", { x: 300, y: 200 }, "esq", "circuito");
    for (const c of cmds) if (c.c === "L") expect(c.x === 150 || c.y === 0 || c.y === 200 || c.x === 300).toBe(true);
  });
});

describe("índice espacial", () => {
  it("acha só quem cruza a área e respeita remover/redefinir", () => {
    const i = new IndiceEspacial(100);
    i.definir("a", { x: 0, y: 0, w: 50, h: 50 });
    i.definir("b", { x: 1000, y: 1000, w: 50, h: 50 });
    expect(i.consultar({ x: -10, y: -10, w: 100, h: 100 })).toEqual(["a"]);
    i.definir("a", { x: 990, y: 990, w: 20, h: 20 });
    expect(i.consultar({ x: -10, y: -10, w: 100, h: 100 })).toEqual([]);
    expect(i.consultar({ x: 980, y: 980, w: 100, h: 100 }).sort()).toEqual(["a", "b"]);
    i.remover("b");
    expect(i.noPonto(1020, 1020)).toBe(null);
    expect(i.noPonto(1000, 1000)).toBe("a");
  });
});

describe("layout agrupado", () => {
  const nos = [no("r1", ""), no("t1", "Trabalho"), no("t2", "Trabalho/Projetos"), no("t3", "Trabalho/Projetos/X"), no("c1", "Casa"), no("#a", null, "tag")];

  it("grupo: só a 1ª camada vira moldura; subpastas caem na moldura da 1ª camada", () => {
    const l = layoutAgrupado(nos, "grupo", "completo");
    const chaves = l.grupos.map((g) => g.chave).sort();
    expect(chaves).toEqual([chaveGrupo("*", "#tags"), chaveGrupo("pessoal", ""), chaveGrupo("pessoal", "Casa"), chaveGrupo("pessoal", "Trabalho")].sort());
    expect(grupoDono(nos[3], "grupo")).toBe(chaveGrupo("pessoal", "Trabalho"));
  });

  it("subgrupo: todas as camadas, aninhadas, com cada cartão dentro da sua moldura", () => {
    const l = layoutAgrupado(nos, "subgrupo", "completo");
    const porChave = new Map(l.grupos.map((g) => [g.chave, g]));
    const proj = porChave.get(chaveGrupo("pessoal", "Trabalho/Projetos"))!;
    const x = porChave.get(chaveGrupo("pessoal", "Trabalho/Projetos/X"))!;
    expect(x.pai).toBe(proj.chave);
    expect(x.nivel).toBe(2);
    // filha dentro da mãe
    expect(x.ret.x).toBeGreaterThanOrEqual(proj.ret.x);
    expect(x.ret.x + x.ret.w).toBeLessThanOrEqual(proj.ret.x + proj.ret.w);
    for (const n of nos) {
      const g = porChave.get(grupoDono(n, "subgrupo")!)!;
      const p = l.pos.get(n.id)!, t = tamanhoDo(n, "completo");
      expect(p.x).toBeGreaterThanOrEqual(g.ret.x);
      expect(p.y + t.h).toBeLessThanOrEqual(g.ret.y + g.ret.h);
    }
  });

  it("molduras de 1ª camada não se sobrepõem e cartões não se sobrepõem", () => {
    const muitos = Array.from({ length: 60 }, (_, i) => no(`n${i}`, ["A", "B", "C", "", "A/x"][i % 5]));
    const l = layoutAgrupado(muitos, "subgrupo", "compacto");
    const topo = l.grupos.filter((g) => g.nivel === 0);
    for (let i = 0; i < topo.length; i++) for (let j = i + 1; j < topo.length; j++) expect(sobrepoe(topo[i].ret, topo[j].ret)).toBe(false);
    const rets = muitos.map((n) => ({ ...l.pos.get(n.id)!, ...tamanhoDo(n, "compacto") }));
    for (let i = 0; i < rets.length; i++) for (let j = i + 1; j < rets.length; j++) expect(sobrepoe(rets[i], rets[j])).toBe(false);
  });

  it("posição salva relativa à moldura é respeitada e a moldura cresce para caber", () => {
    const base = layoutAgrupado(nos, "grupo", "completo");
    const casa = base.grupos.find((g) => g.caminho === "Casa")!;
    const salvas = new Map([["c1", { x: 600, y: 400 }], [chaveSalvaGrupo(casa.chave), { x: 5000, y: 5000 }]]);
    const l = layoutAgrupado(nos, "grupo", "completo", salvas);
    const casa2 = l.grupos.find((g) => g.caminho === "Casa")!;
    expect(casa2.ret.x).toBe(5000);
    expect(l.pos.get("c1")).toEqual({ x: 5600, y: 5400 });
    expect(casa2.ret.w).toBeGreaterThanOrEqual(600 + tamanhoDo(nos[4], "completo").w + PAD);
    expect(posicaoParaSalvar({ x: 5600, y: 5400 }, casa2)).toEqual({ x: 600, y: 400 });
  });

  it("cartão solto acima/à esquerda da moldura fica onde foi solto e a moldura cresce até ele", () => {
    const base = layoutAgrupado([no("a", "P"), no("b", "P")], "grupo", "completo");
    const o = base.grupos[0].origem!;
    const l = layoutAgrupado([no("a", "P"), no("b", "P")], "grupo", "completo", new Map([["a", { x: -50, y: -120 }]]));
    const g = l.grupos[0];
    expect(l.pos.get("a")).toEqual({ x: o.x - 50, y: o.y - 120 });
    expect(g.ret.x).toBe(l.pos.get("a")!.x - PAD);
    expect(g.ret.y).toBe(l.pos.get("a")!.y - CABECALHO);
    // O outro cartão não se mexe.
    expect(l.pos.get("b")).toEqual(base.pos.get("b"));
    expect(posicaoParaSalvar(l.pos.get("a")!, g)).toEqual({ x: -50, y: -120 });
  });
});

describe("layout livre", () => {
  it("é determinístico e mantém quem tem posição salva", () => {
    const nos = Array.from({ length: 12 }, (_, i) => no(`n${i}`, ""));
    const arestas = nos.slice(1).map((n, i) => ({ origem: nos[i].id, destino: n.id, tipo: "wikilink" as const }));
    const a = layoutLivre(nos, arestas, "compacto");
    const b = layoutLivre(nos, arestas, "compacto");
    expect([...a.pos]).toEqual([...b.pos]);
    const fixo = new Map([["n0", { x: 1234, y: -567 }]]);
    expect(layoutLivre(nos, arestas, "compacto", fixo).pos.get("n0")).toEqual({ x: 1234, y: -567 });
  });
  it("com tudo salvo, não simula nada (só copia)", () => {
    const nos = [no("a", ""), no("b", "")];
    const s = new Map([["a", { x: 1, y: 2 }], ["b", { x: 3, y: 4 }]]);
    const l = calcularLayout(nos, [], "livre", "compacto", s);
    expect(l.pos.get("b")).toEqual({ x: 3, y: 4 });
    expect(l.grupos).toEqual([]);
  });
  it("5 mil nós cabem num tempo razoável", () => {
    const nos = Array.from({ length: 5000 }, (_, i) => no(`n${i}`, ""));
    const arestas = Array.from({ length: 8000 }, (_, i) => ({ origem: `n${i % 5000}`, destino: `n${(i * 7 + 3) % 5000}`, tipo: "wikilink" as const }));
    const t0 = performance.now();
    layoutAgrupado(nos.map((n, i) => ({ ...n, pasta: `P${i % 40}/S${i % 7}` })), "subgrupo", "completo");
    const tAgrupado = performance.now() - t0;
    const t1 = performance.now();
    layoutLivre(nos, arestas, "completo");
    const tLivre = performance.now() - t1;
    expect(tAgrupado).toBeLessThan(500);
    expect(tLivre).toBeLessThan(8000);
  });
});

describe("layout foco (arranjo da tela de Conexões)", () => {
  it("quem menciona fica à esquerda, o que é mencionado à direita, tags em cima, resto embaixo", async () => {
    const { layoutFoco, GRUPOS_FOCO } = await import("./layout");
    const nos = [no("c", ""), no("e1", ""), no("e2", ""), no("s1", ""), no("#t", null, "tag"), no("longe", ""), no("link:https://x.com", null, "link")];
    const arestas = [
      { origem: "e1", destino: "c", tipo: "wikilink" as const },
      { origem: "e2", destino: "c", tipo: "wikilink" as const },
      { origem: "c", destino: "s1", tipo: "wikilink" as const },
      { origem: "c", destino: "#t", tipo: "tag" as const },
      { origem: "c", destino: "link:https://x.com", tipo: "wikilink" as const },
    ];
    const l = layoutFoco(nos, arestas, "c", "completo");
    const c = l.pos.get("c")!;
    expect(l.pos.get("e1")!.x).toBeLessThan(c.x);
    expect(l.pos.get("s1")!.x).toBeGreaterThan(c.x);
    expect(l.pos.get("#t")!.y).toBeLessThan(c.y);
    expect(l.pos.get("longe")!.y).toBeGreaterThan(c.y);
    expect(l.lado.get("e2")).toBe("entrada");
    expect(l.lado.get("link:https://x.com")).toBe("externos");
    expect(l.pos.get("longe")!.y).toBeGreaterThan(l.pos.get("link:https://x.com")!.y);
    expect(l.grupos.map((g) => g.chave).sort()).toEqual(Object.values(GRUPOS_FOCO).sort());
  });
});
