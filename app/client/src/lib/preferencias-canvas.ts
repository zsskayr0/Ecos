import { useCallback, useEffect, useState } from "react";

import type { DensidadeCartao, EstiloLinha, ModoAgrupamento, TipoArestaCanvas, TipoNoCanvas } from "@/components/canvas/tipos";
import { lerPreferenciasAplicativo, salvarPreferenciasAplicativo } from "./preferencias-aplicativo";

/**
 * Preferências do Canvas. Moram dentro das preferências do aplicativo (chave `canvas`), então sincronizam por pessoa
 * entre aparelhos junto com o resto. O objeto guardado pode ser parcial (versões antigas, outro aparelho): sempre
 * leia por `prefsCanvas()`, que completa com os padrões e corta valores fora dos limites.
 */
export interface PreferenciasCanvas {
  agrupamento: ModoAgrupamento;
  estiloLinha: EstiloLinha;
  densidade: DensidadeCartao;
  /** 0..1.5 — multiplica o halo por conexões. */
  brilho: number;
  /** Fundo pontilhado. */
  grade: boolean;
  /** Espaçamento base da grade, em unidades do mundo. */
  gradeEspaco: number;
  /** Cartão solto encaixa na grade ao arrastar. */
  imaGrade: boolean;
  setas: boolean;
  particulas: boolean;
  /** Desfoque atrás dos cartões (vidro). Desligar ajuda aparelhos fracos. */
  vidro: boolean;
  tipos: Record<TipoNoCanvas, boolean>;
  arestas: Record<TipoArestaCanvas, boolean>;
  /** Itens sem nenhuma conexão (entre os visíveis). */
  semConexao: boolean;
}

export const PADRAO_CANVAS: PreferenciasCanvas = {
  agrupamento: "grupo",
  estiloLinha: "curva",
  densidade: "completo",
  brilho: 1,
  grade: true,
  gradeEspaco: 24,
  imaGrade: false,
  setas: false,
  particulas: true,
  vidro: true,
  tipos: { nota: true, tarefa: true, evento: false, tag: true, arquivo: true, link: true },
  arestas: { wikilink: true, tag: true, evento_nota: true, evento_tarefa: true, anexo: true },
  semConexao: true,
};

export const LIMITES_CANVAS = { brilho: [0, 1.5], gradeEspaco: [12, 64] } as const;

const entre = (v: unknown, [min, max]: readonly [number, number], padrao: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : padrao;
const umDe = <T extends string>(v: unknown, ops: readonly T[], padrao: T): T => (ops.includes(v as T) ? (v as T) : padrao);
const bool = (v: unknown, padrao: boolean) => (typeof v === "boolean" ? v : padrao);

export function normalizarCanvas(bruto: Partial<PreferenciasCanvas> | undefined | null): PreferenciasCanvas {
  const b = (bruto ?? {}) as Partial<PreferenciasCanvas>;
  const p = PADRAO_CANVAS;
  return {
    agrupamento: umDe(b.agrupamento, ["livre", "grupo", "subgrupo"] as const, p.agrupamento),
    estiloLinha: umDe(b.estiloLinha, ["curva", "circuito", "reta"] as const, p.estiloLinha),
    densidade: umDe(b.densidade, ["compacto", "completo"] as const, p.densidade),
    brilho: entre(b.brilho, LIMITES_CANVAS.brilho, p.brilho),
    grade: bool(b.grade, p.grade),
    gradeEspaco: entre(b.gradeEspaco, LIMITES_CANVAS.gradeEspaco, p.gradeEspaco),
    imaGrade: bool(b.imaGrade, p.imaGrade),
    setas: bool(b.setas, p.setas),
    particulas: bool(b.particulas, p.particulas),
    vidro: bool(b.vidro, p.vidro),
    tipos: Object.fromEntries(Object.entries(p.tipos).map(([k, v]) => [k, bool(b.tipos?.[k as TipoNoCanvas], v)])) as PreferenciasCanvas["tipos"],
    arestas: Object.fromEntries(Object.entries(p.arestas).map(([k, v]) => [k, bool(b.arestas?.[k as TipoArestaCanvas], v)])) as PreferenciasCanvas["arestas"],
    semConexao: bool(b.semConexao, p.semConexao),
  };
}

export function prefsCanvas(): PreferenciasCanvas {
  return normalizarCanvas(lerPreferenciasAplicativo().canvas);
}

export function salvarPrefsCanvas(p: PreferenciasCanvas) {
  salvarPreferenciasAplicativo({ ...lerPreferenciasAplicativo(), canvas: p });
}

/** Hook: lê, ouve mudanças (deste e de outros aparelhos, via sincronia) e grava. */
export function usePreferenciasCanvas(): [PreferenciasCanvas, (mudanca: Partial<PreferenciasCanvas>) => void, () => void] {
  const [prefs, setPrefs] = useState(prefsCanvas);
  useEffect(() => {
    const ouvir = () => setPrefs((atual) => {
      const nova = prefsCanvas();
      return JSON.stringify(nova) === JSON.stringify(atual) ? atual : nova;
    });
    window.addEventListener("ecos:preferencias-aplicativo", ouvir);
    return () => window.removeEventListener("ecos:preferencias-aplicativo", ouvir);
  }, []);
  const alterar = useCallback((mudanca: Partial<PreferenciasCanvas>) => {
    const nova = normalizarCanvas({ ...prefsCanvas(), ...mudanca });
    setPrefs(nova);
    salvarPrefsCanvas(nova);
  }, []);
  const redefinir = useCallback(() => { setPrefs(PADRAO_CANVAS); salvarPrefsCanvas(PADRAO_CANVAS); }, []);
  return [prefs, alterar, redefinir];
}
