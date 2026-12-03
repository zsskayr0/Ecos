import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { graficoApi, type GraficoCanvasDados } from "@/lib/api";
import { mensagemDeErro } from "@/lib/erros";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { completarPastasDoGrafico } from "@/screens/Grafico/pastas-grafico";
import { canvasDoGrafico } from "./dados-canvas";
import type { ArestaCanvas, NoCanvas } from "./tipos";

/** Última resposta por espaço: abrir o Canvas de novo (outra pasta, outra aba) desenha na hora e atualiza depois. */
const cache = new Map<string, GraficoCanvasDados>();

/** Nós e arestas do servidor (`/grafico`) já no formato do Canvas; recarrega a cada mudança do refresh-bus. */
export function useGraficoCanvas(espaco: string | undefined, incluirArquivos = true) {
  const { versao } = useRefreshBus();
  const { equipes } = useMinhasEquipes();
  const chave = `${espaco ?? "*"}|${incluirArquivos}`;
  const [dados, setDados] = useState<GraficoCanvasDados | null>(() => cache.get(chave) ?? null);
  const [erro, setErro] = useState<string | null>(null);

  // Rajadas de `notificar()` (salvar, mover, reindexar) viram um pedido só; a primeira carga sem cache não espera.
  const primeira = useRef(true);
  useEffect(() => {
    let ativo = true;
    if (cache.has(chave)) setDados(cache.get(chave)!);
    const atraso = primeira.current && !cache.has(chave) ? 0 : 600;
    primeira.current = false;
    const t = window.setTimeout(() => {
      (incluirArquivos ? graficoApi.obterCanvas(espaco) : graficoApi.obter(espaco) as Promise<GraficoCanvasDados>).then((g) => completarPastasDoGrafico(g as never) as Promise<GraficoCanvasDados>).then((g) => {
        if (!ativo) return;
        cache.set(chave, g);
        setDados(g);
        setErro(null);
      }).catch((e) => {
        if (ativo) { setDados((d) => d ?? { nos: [], arestas: [] }); setErro(mensagemDeErro(e, "Não foi possível carregar o canvas. Tente novamente.")); }
      });
    }, atraso);
    return () => { ativo = false; window.clearTimeout(t); };
  }, [versao, chave, espaco, incluirArquivos]);

  const nomeEspaco = useCallback((e: string | null) => !e ? undefined : e === "pessoal" ? "Pessoal" : equipes.find((q) => `equipe:${q.id}` === e)?.nome ?? "Equipe", [equipes]);
  const canvas = useMemo<{ nos: NoCanvas[]; arestas: ArestaCanvas[] } | null>(() => dados ? canvasDoGrafico(dados, nomeEspaco) : null, [dados, nomeEspaco]);
  return { canvas, erro };
}
