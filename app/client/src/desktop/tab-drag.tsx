import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useWorkspace } from "./workspace-store";

export interface TabArrastada {
  tabId: string;
  paneId: string;
  titulo: string;
}

/** Onde a aba cairia se fosse solta agora: entre as abas de uma barra, ou numa zona do conteúdo de uma pane. */
export type AlvoArraste =
  | { tipo: "aba"; paneId: string; indice: number }
  | { tipo: "zona"; paneId: string; zona: "left" | "center" | "right" };

interface TabDragState {
  arrastando: TabArrastada | null;
  alvo: AlvoArraste | null;
  /** Liga o `onPointerDown` de uma aba: se o ponteiro andar o bastante, vira arrasto; senão continua sendo um clique. */
  aoPressionarAba: (e: ReactPointerEvent<HTMLElement>, tab: TabArrastada) => void;
}

const TabDragContext = createContext<TabDragState | null>(null);

/** Distância (px) que o ponteiro precisa andar antes de o clique virar arrasto. */
const LIMIAR_PX = 6;

/**
 * Arrasto de abas por eventos de ponteiro (mouse, toque e caneta), sem a API nativa de arrastar e soltar do HTML — que
 * o navegador cancela por conta própria em alguns ambientes e não existe de fato no toque. O alvo sai de
 * `elementsFromPoint`: barras de abas (`data-pane-tabbar`) dão a posição entre as abas (`data-tab-id`); o conteúdo de
 * uma pane (`data-pane-conteudo`) dá as zonas esquerda/centro/direita.
 */
export function TabDragProvider({ children }: { children: ReactNode }) {
  const { state, dispatch } = useWorkspace();
  const stateRef = useRef(state);
  stateRef.current = state;
  const [arrastando, setArrastando] = useState<TabArrastada | null>(null);
  const [alvo, setAlvo] = useState<AlvoArraste | null>(null);
  // A posição do ponteiro NÃO é estado: a aba arrastada e o fantasma são movidos direto no DOM (sem re-render a cada pixel).
  const fantasma = useRef<HTMLDivElement | null>(null);
  const ultimo = useRef<{ x: number; y: number } | null>(null);
  const encerrarGesto = useRef<(() => void) | null>(null);

  useEffect(() => () => encerrarGesto.current?.(), []);

  const aoPressionarAba = useCallback(
    (e: ReactPointerEvent<HTMLElement>, tab: TabArrastada) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
      encerrarGesto.current?.();
      const pointerId = e.pointerId;
      const inicio = { x: e.clientX, y: e.clientY };
      let comecou = false;
      let alvoAtual: AlvoArraste | null = null;
      let elArrastada: HTMLElement | null = null;
      let quadro = 0;
      // Retângulos das abas medidos uma vez por barra, antes de qualquer deslize: com transform aplicado, medir de novo faria o alvo oscilar.
      const medidas = new Map<HTMLElement, { id: string; centro: number }[]>();

      function descobrirAlvo(x: number, y: number): AlvoArraste | null {
        const seletor = "[data-pane-tabbar],[data-pane-conteudo]";
        const topo = document.elementsFromPoint(x, y).find((el) => el.closest(seletor));
        const el = topo?.closest<HTMLElement>(seletor);
        if (!el) return null;
        const paneBarra = el.getAttribute("data-pane-tabbar");
        if (paneBarra) {
          let abas = medidas.get(el);
          if (!abas) {
            abas = [...el.querySelectorAll<HTMLElement>("[data-tab-id]")].filter((t) => t.dataset.tabId !== tab.tabId).map((t) => {
              const r = t.getBoundingClientRect();
              return { id: t.dataset.tabId ?? "", centro: r.left + r.width / 2 };
            });
            medidas.set(el, abas);
          }
          const indice = abas.filter((t) => x > t.centro).length;
          return { tipo: "aba", paneId: paneBarra, indice };
        }
        const r = el.getBoundingClientRect();
        const fracao = (x - r.left) / r.width;
        return { tipo: "zona", paneId: el.getAttribute("data-pane-conteudo") ?? "", zona: fracao < 0.25 ? "left" : fracao > 0.75 ? "right" : "center" };
      }

      function aplicar(destino: AlvoArraste) {
        if (destino.tipo === "aba") {
          dispatch({ type: "move-tab", tabId: tab.tabId, toPaneId: destino.paneId, index: destino.indice });
          return;
        }
        const propria = tab.paneId === destino.paneId;
        const unicaAbaDaPane = propria && stateRef.current.panes.find((p) => p.id === destino.paneId)?.tabs.length === 1;
        if (destino.zona === "center") {
          if (!propria) dispatch({ type: "move-tab", tabId: tab.tabId, toPaneId: destino.paneId });
        } else if (!unicaAbaDaPane) {
          dispatch({ type: "move-tab-to-new-pane", tabId: tab.tabId, nextToPaneId: destino.paneId, side: destino.zona });
        }
      }

      function mesmoAlvo(a: AlvoArraste | null, b: AlvoArraste | null) {
        if (a === b) return true;
        if (!a || !b || a.tipo !== b.tipo || a.paneId !== b.paneId) return false;
        return a.tipo === "aba" ? a.indice === (b as typeof a).indice : a.zona === (b as typeof a).zona;
      }

      // Um quadro por vez: o estado do React só muda quando o alvo muda; o resto é transform direto no DOM.
      function desenhar() {
        quadro = 0;
        const p = ultimo.current;
        if (!p || !comecou) return;
        const novoAlvo = descobrirAlvo(p.x, p.y);
        const naPropriaBarra = novoAlvo?.tipo === "aba" && novoAlvo.paneId === tab.paneId;
        if (!mesmoAlvo(novoAlvo, alvoAtual)) { alvoAtual = novoAlvo; setAlvo(novoAlvo); }
        if (!elArrastada) {
          elArrastada = document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tab.tabId)}"]`);
          // Os primeiros pixels (limiar do clique) entram suavizados, sem "pulo" ao pegar a aba.
          if (elArrastada) { const el = elArrastada; el.style.transition = "transform 120ms ease-out"; window.setTimeout(() => { el.style.transition = ""; }, 130); }
        }
        if (elArrastada) elArrastada.style.transform = naPropriaBarra ? `translate3d(${p.x - inicio.x}px,0,0) scale(1.03)` : "";
        if (fantasma.current) fantasma.current.style.transform = `translate3d(${p.x + 12}px,${p.y + 12}px,0)`;
      }

      function aoMover(ev: PointerEvent) {
        if (ev.pointerId !== pointerId) return;
        if (!comecou) {
          if (Math.hypot(ev.clientX - inicio.x, ev.clientY - inicio.y) < LIMIAR_PX) return;
          comecou = true;
          document.body.style.cursor = "grabbing";
          document.body.style.userSelect = "none";
          setArrastando(tab);
        }
        ultimo.current = { x: ev.clientX, y: ev.clientY };
        if (!quadro) quadro = requestAnimationFrame(desenhar);
      }

      function finalizar(soltar: boolean) {
        window.removeEventListener("pointermove", aoMover);
        window.removeEventListener("pointerup", aoSoltar);
        window.removeEventListener("pointercancel", aoCancelar);
        window.removeEventListener("keydown", aoTecla);
        encerrarGesto.current = null;
        if (quadro) cancelAnimationFrame(quadro);
        quadro = 0;
        const solta = elArrastada;
        const antes = solta && comecou && soltar && alvoAtual?.tipo === "aba" && alvoAtual.paneId === tab.paneId ? solta.getBoundingClientRect().left : null;
        if (solta && antes === null) solta.style.transform = "";
        ultimo.current = null;
        if (comecou) {
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          if (soltar && alvoAtual) aplicar(alvoAtual);
          // Assenta a aba no lugar novo deslizando do ponto onde foi solta (FLIP), em vez de saltar.
          if (solta && antes !== null) {
            solta.style.zIndex = "20";
            requestAnimationFrame(() => requestAnimationFrame(() => {
              solta.style.transition = "none";
              solta.style.transform = "";
              const delta = antes - solta.getBoundingClientRect().left;
              if (Math.abs(delta) < 1) { solta.style.transition = ""; solta.style.zIndex = ""; return; }
              solta.style.transform = `translate3d(${delta}px,0,0)`;
              void solta.offsetWidth;
              solta.style.transition = "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";
              solta.style.transform = "";
              window.setTimeout(() => { solta.style.transition = ""; solta.style.zIndex = ""; }, 200);
            }));
          }
          // O clique que o navegador dispara depois de soltar não pode ativar a aba nem fechar nada.
          const engolir = (ev: MouseEvent) => {
            ev.stopPropagation();
            ev.preventDefault();
          };
          window.addEventListener("click", engolir, { capture: true, once: true });
          window.setTimeout(() => window.removeEventListener("click", engolir, true), 0);
        }
        setArrastando(null);
        setAlvo(null);
      }
      function aoSoltar(ev: PointerEvent) {
        if (ev.pointerId === pointerId) finalizar(true);
      }
      function aoCancelar(ev: PointerEvent) {
        if (ev.pointerId === pointerId) finalizar(false);
      }
      function aoTecla(ev: KeyboardEvent) {
        if (ev.key === "Escape") finalizar(false);
      }

      window.addEventListener("pointermove", aoMover);
      window.addEventListener("pointerup", aoSoltar);
      window.addEventListener("pointercancel", aoCancelar);
      window.addEventListener("keydown", aoTecla);
      encerrarGesto.current = () => finalizar(false);
    },
    [dispatch],
  );

  const value = useMemo<TabDragState>(() => ({ arrastando, alvo, aoPressionarAba }), [arrastando, alvo, aoPressionarAba]);
  return (
    <TabDragContext.Provider value={value}>
      {children}
      {/* Dentro da própria barra a aba desliza no lugar (sem fantasma); fora dela, o rótulo acompanha o ponteiro. */}
      {arrastando && !(alvo?.tipo === "aba" && alvo.paneId === arrastando.paneId) && (
        <div
          aria-hidden
          ref={(el) => {
            fantasma.current = el;
            if (el && ultimo.current) el.style.transform = `translate3d(${ultimo.current.x + 12}px,${ultimo.current.y + 12}px,0)`;
          }}
          className="pointer-events-none fixed left-0 top-0 z-[1000] max-w-[220px] truncate rounded-md border border-cyan/50 bg-surface-2 px-3 py-1.5 text-xs text-text-primary shadow-nav will-change-transform"
        >
          {arrastando.titulo}
        </div>
      )}
    </TabDragContext.Provider>
  );
}

export function useTabDrag() {
  const ctx = useContext(TabDragContext);
  if (!ctx) throw new Error("useTabDrag must be used inside <TabDragProvider>");
  return ctx;
}
