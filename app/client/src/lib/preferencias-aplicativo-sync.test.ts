import { afterEach, expect, it, vi } from "vitest";
import { ESTADO_VAZIO } from "@/components/views/filtros/modelo";
import { preferenciasAplicativoApi } from "./api";
import { lerPreferenciasAplicativo, salvarPreferenciasAplicativo } from "./preferencias-aplicativo";
import { iniciarSincroniaPreferenciasAplicativo } from "./preferencias-aplicativo-sync";
import type { VisualizacaoPersonalizada } from "./visualizacoes";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });

it("reenvia só a exclusão pendente após reabrir o app e incorpora a visualização de outro aparelho", async () => {
  vi.useFakeTimers();
  const vista: VisualizacaoPersonalizada = { id: "a", nome: "A", contexto: "tarefas", modo: "tabela", modoMobile: "lista", filtros: ESTADO_VAZIO };
  const outra = { ...vista, id: "b", nome: "B" };
  const remoto = (visualizacoes: VisualizacaoPersonalizada[]) => ({ definido: true, dados: { visualizacoes, visualizacoesIniciadas: true }, atualizado_em: null });
  vi.spyOn(preferenciasAplicativoApi, "obter").mockResolvedValue(remoto([vista]));
  const salvar = vi.spyOn(preferenciasAplicativoApi, "salvar").mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(remoto([outra]));
  let parar = iniciarSincroniaPreferenciasAplicativo("perfil");
  try {
    await vi.advanceTimersByTimeAsync(0);
    salvarPreferenciasAplicativo({ ...lerPreferenciasAplicativo(), visualizacoes: [] });
    await vi.advanceTimersByTimeAsync(800);
    parar();
    parar = iniciarSincroniaPreferenciasAplicativo("perfil");
    await vi.advanceTimersByTimeAsync(0);
    expect(salvar).toHaveBeenLastCalledWith(expect.any(Object), { a: null });
    expect(lerPreferenciasAplicativo().visualizacoes).toEqual([outra]);
  } finally { parar(); }
});
