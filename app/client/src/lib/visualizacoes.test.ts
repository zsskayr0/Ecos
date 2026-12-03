import { describe, expect, it } from "vitest";
import { ESTADO_VAZIO } from "@/components/views/filtros/modelo";
import { lerVisualizacoes, modoDaVisualizacao } from "./visualizacoes";

describe("visualizações personalizadas", () => {
  const quadro = { id: "1", nome: "Quadro", contexto: "tarefas" as const, modo: "kanban" as const, modoMobile: "lista" as const, filtros: ESTADO_VAZIO };

  it("mantém a definição válida e descarta dados incompletos", () => {
    expect(lerVisualizacoes([quadro, { ...quadro, modo: "inexistente" }, { ...quadro, filtros: null }])).toEqual([quadro]);
    expect(lerVisualizacoes(null)).toEqual([]);
  });

  it("usa a adaptação escolhida no celular", () => {
    expect(modoDaVisualizacao(quadro, true)).toBe("kanban");
    expect(modoDaVisualizacao(quadro, false)).toBe("lista");
  });
});
