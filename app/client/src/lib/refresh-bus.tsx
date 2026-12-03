import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * Tiny "something changed" bus — deliberately no cache/query lib (the
 * front-end scope doesn't call for one). Any screen that needs to reflect
 * a mutation made elsewhere (Capture creating a Nota/Tarefa/Transacao, for
 * example) includes `versao` in its own data-fetching `useEffect`'s
 * dependency array.
 */
interface RefreshBus {
  versao: number;
  notificar: () => void;
}

const RefreshContext = createContext<RefreshBus | null>(null);

export function RefreshProvider({ children }: { children: ReactNode }) {
  const [versao, setVersao] = useState(0);
  const notificar = useCallback(() => setVersao((v) => v + 1), []);
  const value = useMemo(() => ({ versao, notificar }), [versao, notificar]);
  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}

export function useRefreshBus() {
  const ctx = useContext(RefreshContext);
  if (!ctx) throw new Error("useRefreshBus must be used inside <RefreshProvider>");
  return ctx;
}

/** Versão do bus, ou `null` fora de um `<RefreshProvider>` (componentes de exibição que também rodam isolados). */
export function useVersaoOpcional(): number | null {
  return useContext(RefreshContext)?.versao ?? null;
}

/**
 * Pausa o bus para uma parte da tela que não está à vista (aba oculta do desktop): lá dentro a `versao` fica parada,
 * então nada recarrega nem re-renderiza a cada `notificar()`. Ao voltar a aparecer, a versão salta direto para a atual
 * e cada tela recarrega uma vez só, não uma por aviso perdido. `notificar` continua valendo o do app inteiro.
 */
export function PausarRefresh({ pausado, children }: { pausado: boolean; children: ReactNode }) {
  const ctx = useContext(RefreshContext);
  const congelada = useRef(ctx?.versao ?? 0);
  if (ctx && !pausado) congelada.current = ctx.versao;
  const versao = congelada.current;
  const notificar = ctx?.notificar;
  const value = useMemo(() => (notificar ? { versao, notificar } : null), [versao, notificar]);
  if (!value) return <>{children}</>;
  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}
