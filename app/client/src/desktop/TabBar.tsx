import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus, X } from "lucide-react";
import { MoverAbaMenu } from "./MoverAbaMenu";
import { RAIL_PRINCIPAL, RAIL_UTILITARIOS, moduloDaRota, moduloPorId, tituloDaRota } from "./modules";
import { useTabDrag } from "./tab-drag";
import { useWorkspace, type Pane } from "./workspace-store";

/** Lugar, na barra do topo, onde as guias moram enquanto há um painel só (com painéis divididos, cada um mantém a sua faixa). */
export const GuiasSlotContext = createContext<HTMLElement | null>(null);

export function TabBar({ pane }: { pane: Pane }) {
  const { state, dispatch, fechando } = useWorkspace();
  const slot = useContext(GuiasSlotContext);
  const naBarra = !!slot && state.panes.length === 1;
  const [anuncio, setAnuncio] = useState("");
  const [menuAba, setMenuAba] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const { arrastando, alvo, aoPressionarAba } = useTabDrag();
  const [menuAberto, setMenuAberto] = useState(false);

  // Posição (entre as abas que sobram, sem a arrastada) onde a aba cairia nesta barra; `null` se o alvo é outro lugar.
  const indiceAlvo = arrastando && alvo?.tipo === "aba" && alvo.paneId === pane.id ? alvo.indice : null;
  const semArrastada = pane.tabs.filter((t) => t.id !== arrastando?.tabId);
  // Reordenar dentro desta barra: a aba acompanha o ponteiro e as vizinhas deslizam (com um leve desfoque), como nas abas das visualizações.
  const deslizando = arrastando?.paneId === pane.id && alvo?.tipo === "aba" && alvo.paneId === pane.id;
  const origemIdx = deslizando ? pane.tabs.findIndex((t) => t.id === arrastando?.tabId) : -1;
  const larguraArrastada = deslizando && origemIdx >= 0 ? (document.querySelector<HTMLElement>(`[data-tab-id="${arrastando!.tabId}"]`)?.offsetWidth ?? 0) + 6 : 0;

  const barra = (
    <div
      data-pane-tabbar={pane.id}
      className={naBarra
        ? "relative flex h-full min-w-0 items-center gap-1 rounded-lg transition-colors data-[drop-alvo=true]:bg-cyan/20"
        : "relative flex h-12 shrink-0 items-stretch gap-1 bg-base pr-2 transition-colors data-[drop-alvo=true]:bg-cyan/20"}
    >
      <div role="tablist" className={naBarra ? "flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]" : "flex min-w-0 flex-1 items-stretch gap-1.5 overflow-x-auto px-2 py-2 [scrollbar-width:none]"}>
        {pane.tabs.map((tab) => {
          const ativa = tab.id === pane.activeTabId;
          const Icone = moduloDaRota(tab.path).icone;
          const indiceDaAba = pane.tabs.findIndex((t) => t.id === tab.id);
          const destinoIdx = deslizando && alvo?.tipo === "aba" ? alvo.indice : -1;
          const arrastadaAgora = deslizando && indiceDaAba === origemIdx;
          let deslocamentoX = 0;
          if (deslizando && origemIdx >= 0) {
            if (!arrastadaAgora && origemIdx < indiceDaAba && indiceDaAba <= destinoIdx) deslocamentoX = -larguraArrastada;
            else if (!arrastadaAgora && destinoIdx <= indiceDaAba && indiceDaAba < origemIdx) deslocamentoX = larguraArrastada;
          }
          const marcadorAntes = !deslizando && indiceAlvo !== null && arrastando?.tabId !== tab.id && semArrastada.findIndex((t) => t.id === tab.id) === indiceAlvo;
          const titulo = tab.title || tituloDaRota(tab.path);
          return (
            <div
              key={tab.id}
              role="tab"
              data-tab-id={tab.id}
              aria-selected={ativa}
              tabIndex={ativa ? 0 : -1}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                const i = pane.tabs.findIndex((t) => t.id === tab.id);
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dispatch({ type: "activate-tab", paneId: pane.id, tabId: tab.id }); return; }
                if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenuAba({ tabId: tab.id, x: r.left, y: r.bottom });
                  return;
                }
                if (e.key === "Delete") { e.preventDefault(); dispatch({ type: "close-tab", paneId: pane.id, tabId: tab.id }); return; }
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
                e.preventDefault();
                const passo = e.key === "ArrowLeft" ? -1 : 1;
                // Ctrl+Shift+setas (ou Alt+setas) reordenam a aba: alternativa ao arrastar. Setas simples movem o foco.
                if ((e.altKey || (e.ctrlKey && e.shiftKey)) && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                  const destino = i + passo;
                  if (destino < 0 || destino >= pane.tabs.length) return;
                  dispatch({ type: "move-tab", tabId: tab.id, toPaneId: pane.id, index: destino });
                  setAnuncio(`${tab.title || tituloDaRota(tab.path)} movida para a posição ${destino + 1} de ${pane.tabs.length}`);
                  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab-id="${tab.id}"]`)?.focus());
                  return;
                }
                const j = e.key === "Home" ? 0 : e.key === "End" ? pane.tabs.length - 1 : (i + passo + pane.tabs.length) % pane.tabs.length;
                const alvoTab = pane.tabs[j];
                dispatch({ type: "activate-tab", paneId: pane.id, tabId: alvoTab.id });
                requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab-id="${alvoTab.id}"]`)?.focus());
              }}
              ref={(el) => {
                // Congela a largura atual: a animação parte dela em vez de esperar o teto de 200px.
                if (el && fechando.includes(tab.id) && !el.style.getPropertyValue("--ecos-aba-w")) el.style.setProperty("--ecos-aba-w", `${el.offsetWidth}px`);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenuAba({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
              onPointerDown={(e) => aoPressionarAba(e, { tabId: tab.id, paneId: pane.id, titulo })}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  dispatch({ type: "close-tab", paneId: pane.id, tabId: tab.id });
                }
              }}
              onClick={() => dispatch({ type: "activate-tab", paneId: pane.id, tabId: tab.id })}
              style={deslizando && !arrastadaAgora && deslocamentoX ? { transform: `translate3d(${deslocamentoX}px,0,0)` } : undefined}
              className={`group relative flex max-w-[200px] cursor-pointer touch-none select-none items-center gap-2 border px-3 transition-colors ${fechando.includes(tab.id) ? "ecos-aba-saindo" : ""} ${
                naBarra
                  // Na barra do topo a guia ativa repete o realce do item ativo do menu lateral (bg-surface-2); as outras só ganham fundo ao passar o mouse.
                  ? `h-8 rounded-lg border-transparent text-[13px] ${ativa ? "bg-surface-3 font-medium text-text-primary" : "text-text-muted hover:bg-surface-2 hover:text-text-secondary"}`
                  : `rounded-xl text-xs ${ativa ? "border-border bg-surface-2 text-text-primary shadow-sm" : "border-transparent bg-surface-1 text-text-muted hover:bg-surface-2 hover:text-text-secondary"}`
              } ${deslizando ? (arrastadaAgora ? "z-20 cursor-grabbing shadow-nav" : "transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none opacity-70") : arrastando?.tabId === tab.id ? "opacity-40" : ""}`}
            >
              {marcadorAntes && <span className="absolute -left-1 inset-y-1 w-0.5 rounded-full bg-cyan" />}
              <Icone size={13} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">{titulo}</span>
              <button
                type="button"
                aria-label="Fechar aba"
                onClick={(e) => {
                  e.stopPropagation();
                  dispatch({ type: "close-tab", paneId: pane.id, tabId: tab.id });
                }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-3 hover:text-text-primary ${
                  ativa ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                }`}
              >
                <X size={11} strokeWidth={2} />
              </button>
            </div>
          );
        })}
        {indiceAlvo !== null && indiceAlvo === semArrastada.length && <span className="my-1 w-0.5 shrink-0 bg-cyan" />}
      </div>

      <span role="status" aria-live="polite" className="sr-only">{anuncio}</span>
      {menuAba && (
        <MoverAbaMenu
          tabId={menuAba.tabId}
          x={menuAba.x}
          y={menuAba.y}
          panes={state.panes}
          aoAnunciar={setAnuncio}
          aoFechar={() => {
            const id = menuAba.tabId;
            setMenuAba(null);
            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus());
          }}
        />
      )}

      <div className={`relative shrink-0 ${naBarra ? "ml-1" : ""}`}>
        <button
          type="button"
          aria-label="Abrir módulo neste painel"
          title="Abrir módulo neste painel"
          onClick={() => setMenuAberto((v) => !v)}
          className={`${naBarra ? "rounded-lg" : "mt-2 rounded-xl"} flex h-8 w-8 items-center justify-center text-text-muted hover:bg-surface-2 hover:text-text-primary`}
        >
          <Plus size={15} strokeWidth={1.75} />
        </button>
        {menuAberto && (
          <MenuModulos
            aoEscolher={(path) => {
              dispatch({ type: "focus-pane", paneId: pane.id });
              dispatch({ type: "open", path, where: "focused", reuse: "nenhum" });
              setMenuAberto(false);
            }}
            aoFechar={() => setMenuAberto(false)}
          />
        )}
      </div>
    </div>
  );
  return naBarra ? createPortal(barra, slot) : barra;
}

function MenuModulos({ aoEscolher, aoFechar }: { aoEscolher: (path: string) => void; aoFechar: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function fora(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) aoFechar();
    }
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") aoFechar();
    }
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("keydown", esc);
    };
  }, [aoFechar]);

  return (
    <div
      ref={ref}
      className="absolute right-0 top-full z-40 w-48 rounded-xl border border-border bg-surface-2 p-1 shadow-nav ecos-fade-in"
    >
      {[...RAIL_PRINCIPAL, ...RAIL_UTILITARIOS].map((id) => {
        const modulo = moduloPorId(id);
        return (
          <button
            key={id}
            type="button"
            onClick={() => aoEscolher(modulo.raiz)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface-3"
          >
            <modulo.icone size={14} strokeWidth={1.75} className="text-text-muted" />
            {modulo.titulo}
          </button>
        );
      })}
    </div>
  );
}

