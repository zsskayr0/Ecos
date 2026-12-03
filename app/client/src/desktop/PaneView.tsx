import { useContext } from "react";
import { GuiasSlotContext, TabBar } from "./TabBar";
import { TabContent } from "./TabContent";
import { useTabDrag } from "./tab-drag";
import { useZonaArraste } from "@/lib/arraste-itens";
import { useWorkspace, type Pane } from "./workspace-store";

/** Só existe durante um arraste de aba, e só desenha: bordas laterais dividem o painel, o centro move a aba para dentro dele. Quem decide o alvo é `tab-drag.tsx`. */
function DropZones({ pane, semFaixa }: { pane: Pane; semFaixa: boolean }) {
  const { arrastando, alvo } = useTabDrag();
  if (!arrastando) return null;

  const propria = arrastando.paneId === pane.id;
  const unicaAbaDaPane = propria && pane.tabs.length === 1;
  const zona = alvo?.tipo === "zona" && alvo.paneId === pane.id ? alvo.zona : null;

  const destaque = "absolute inset-y-2 rounded-lg border border-cyan/60 bg-cyan/10 transition-all";
  return (
    <div className={`pointer-events-none absolute inset-0 ${semFaixa ? "top-0" : "top-9"} z-30`}>
      {zona === "left" && !unicaAbaDaPane && <div className={`${destaque} left-2 w-1/2`} />}
      {zona === "right" && !unicaAbaDaPane && <div className={`${destaque} right-2 w-1/2`} />}
      {zona === "center" && !propria && <div className={`${destaque} inset-x-2`} />}
    </div>
  );
}

export function PaneView({ pane, focada }: { pane: Pane; focada: boolean }) {
  const { state, dispatch, fechando } = useWorkspace();
  /** Arraste de item da sidebar: a faixa da borda onde soltar abre o item ao lado (quem decide é `arraste-itens`). */
  const zonaArraste = useZonaArraste();
  const zonaExterna = zonaArraste?.paneId === pane.id ? zonaArraste.lado : null;
  const guiasNoTopo = !!useContext(GuiasSlotContext) && state.panes.length === 1;
  const recolhendo = state.panes.length > 1 && pane.tabs.length > 0 && pane.tabs.every((t) => fechando.includes(t.id));

  return (
    <section
      aria-label="Painel"
      onPointerDownCapture={() => dispatch({ type: "focus-pane", paneId: pane.id })}
      className={`relative flex min-w-[320px] flex-col bg-base ${focada ? "" : "opacity-[0.97]"}`}
      style={
        recolhendo
          ? { flex: "0 1 0px", minWidth: 0, opacity: 0, overflow: "hidden", transition: "flex-grow 180ms ease, opacity 180ms ease" }
          : { flex: `${pane.size} 1 0px` }
      }
    >
      <TabBar pane={pane} />
      <div data-pane-conteudo={pane.id} className="relative min-h-0 flex-1">
        {zonaExterna && <div aria-hidden className={`pointer-events-none absolute inset-y-2 z-30 flex items-center justify-center rounded-lg border border-cyan/60 bg-cyan/15 ${zonaExterna === "left" ? "left-1" : "right-1"}`} style={{ width: 64 }}><span className="whitespace-nowrap text-xs font-medium text-cyan [writing-mode:vertical-rl]">Abrir ao lado</span></div>}
        {/* Ordem fixa (por id), não a da barra: reordenar abas movia no DOM a árvore inteira de cada aba oculta. Só uma aparece. */}
        {[...pane.tabs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((tab) => (
          <TabContent key={tab.id} tabId={tab.id} path={tab.path} visible={tab.id === pane.activeTabId} fechando={fechando.includes(tab.id)} />
        ))}
      </div>
      <DropZones pane={pane} semFaixa={guiasNoTopo} />
    </section>
  );
}
