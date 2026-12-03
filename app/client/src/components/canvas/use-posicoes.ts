import { useCallback, useEffect, useRef, useState } from "react";

import { canvasApi } from "@/lib/api";
import type { ModoAgrupamento, Ponto } from "./tipos";

const MODOS: ModoAgrupamento[] = ["livre", "grupo", "subgrupo"];
const ATRASO_ENVIO_MS = 600;

/** Cache do processo: voltar a um contexto já aberto não espera o servidor. */
const cache = new Map<string, Map<string, Ponto>>();
const chaveCache = (contexto: string, modo: ModoAgrupamento) => `${contexto}\u0000${modo}`;

/**
 * Posições salvas do Canvas por contexto, para os três modos (carregados juntos: trocar de modo é imediato).
 * Gravações são agrupadas e enviadas com atraso curto; se falhar (offline), ficam pendentes e vão na próxima.
 * `posicoes` é `undefined` enquanto o primeiro carregamento não volta.
 */
export function usePosicoesCanvas(contexto: string) {
  const [estado, setEstado] = useState<Record<ModoAgrupamento, Map<string, Ponto>> | undefined>(() => {
    const ok = MODOS.every((m) => cache.has(chaveCache(contexto, m)));
    return ok ? Object.fromEntries(MODOS.map((m) => [m, cache.get(chaveCache(contexto, m))!])) as Record<ModoAgrupamento, Map<string, Ponto>> : undefined;
  });
  const pendentes = useRef(new Map<string, { contexto: string; modo: ModoAgrupamento; posicoes: Map<string, Ponto>; remover?: Set<string> }>());
  const temporizador = useRef<number | undefined>(undefined);

  useEffect(() => {
    let ativo = true;
    Promise.all(MODOS.map((m) => canvasApi.layout(contexto, m).then((r) => [m, new Map(Object.entries(r.posicoes))] as const)))
      .then((pares) => {
        if (!ativo) return;
        for (const [m, mapa] of pares) {
          // O que ainda não subiu prevalece sobre o que veio do servidor.
          const pend = pendentes.current.get(chaveCache(contexto, m));
          if (pend) for (const [k, v] of pend.posicoes) mapa.set(k, v);
          cache.set(chaveCache(contexto, m), mapa);
        }
        setEstado(Object.fromEntries(pares.map(([m]) => [m, cache.get(chaveCache(contexto, m))!])) as Record<ModoAgrupamento, Map<string, Ponto>>);
      })
      .catch(() => {
        // Servidor sem a rota (versão antiga) ou offline: segue com o que houver no cache, ou com nada.
        if (ativo) setEstado((e) => e ?? { livre: new Map(), grupo: new Map(), subgrupo: new Map() });
      });
    return () => { ativo = false; };
  }, [contexto]);

  const enviar = useCallback(async () => {
    const lote = [...pendentes.current.values()];
    pendentes.current.clear();
    for (const p of lote) {
      try {
        await canvasApi.salvarLayout(p.contexto, p.modo, Object.fromEntries(p.posicoes), [...(p.remover ?? [])]);
      } catch {
        const k = chaveCache(p.contexto, p.modo);
        const atual = pendentes.current.get(k);
        pendentes.current.set(k, { ...p, posicoes: new Map([...p.posicoes, ...(atual?.posicoes ?? [])]), remover: new Set([...(p.remover ?? []), ...(atual?.remover ?? [])]) });
      }
    }
  }, []);

  useEffect(() => () => { window.clearTimeout(temporizador.current); void enviar(); }, [enviar]);

  const salvar = useCallback((modo: ModoAgrupamento, mudancas: Map<string, Ponto>) => {
    const k = chaveCache(contexto, modo);
    const mapa = new Map(cache.get(k) ?? []);
    for (const [c, v] of mudancas) mapa.set(c, v);
    cache.set(k, mapa);
    setEstado((e) => e ? { ...e, [modo]: mapa } : e);
    const atual = pendentes.current.get(k);
    const remover = new Set(atual?.remover ?? []);
    for (const c of mudancas.keys()) remover.delete(c);
    pendentes.current.set(k, { contexto, modo, posicoes: new Map([...(atual?.posicoes ?? []), ...mudancas]), remover });
    window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => void enviar(), ATRASO_ENVIO_MS);
  }, [contexto, enviar]);

  const reorganizar = useCallback(async (modo: ModoAgrupamento) => {
    const k = chaveCache(contexto, modo);
    pendentes.current.delete(k);
    cache.set(k, new Map());
    setEstado((e) => e ? { ...e, [modo]: new Map() } : e);
    try { await canvasApi.apagarLayout(contexto, modo); } catch { /* offline: some só neste aparelho até a próxima carga */ }
  }, [contexto]);

  /** Esquece chaves em todos os modos (ex.: item tirado da mesa). */
  const tirar = useCallback((chaves: string[]) => {
    for (const modo of MODOS) {
      const k = chaveCache(contexto, modo);
      const mapa = new Map(cache.get(k) ?? []);
      for (const c of chaves) mapa.delete(c);
      cache.set(k, mapa);
      const atual = pendentes.current.get(k);
      const posicoes = new Map(atual?.posicoes ?? []);
      for (const c of chaves) posicoes.delete(c);
      pendentes.current.set(k, { contexto, modo, posicoes, remover: new Set([...(atual?.remover ?? []), ...chaves]) });
    }
    setEstado((e) => e ? Object.fromEntries(MODOS.map((m) => [m, cache.get(chaveCache(contexto, m))!])) as Record<ModoAgrupamento, Map<string, Ponto>> : e);
    window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => void enviar(), ATRASO_ENVIO_MS);
  }, [contexto, enviar]);

  return { posicoes: estado, salvar, reorganizar, tirar };
}
