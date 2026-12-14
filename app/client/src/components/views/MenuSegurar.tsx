import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ItemMenuExplorador } from "@/desktop/MenuExplorador";
import { useEscFecha } from "@/components/common/Dialog";

export interface AlvoSegurar { elemento: HTMLElement; rect: DOMRect }

/** Menu do toque longo no celular: o item salta no lugar e as opções saem em pílulas. `desfocar` borra o resto (Feed). */
export function MenuSegurar({ alvo, itens, desfocar, aoFechar }: { alvo: AlvoSegurar; itens: ItemMenuExplorador[]; desfocar: boolean; aoFechar: () => void }) {
  const copia = useRef<HTMLDivElement>(null);
  const caixa = useRef<HTMLDivElement>(null);
  const [topo, setTopo] = useState(alvo.rect.top);
  const [saltou, setSaltou] = useState(false);
  const abertoEm = useRef(Date.now());
  useEscFecha(true, aoFechar);

  useLayoutEffect(() => {
    const clone = alvo.elemento.cloneNode(true) as HTMLElement;
    clone.style.margin = "0";
    copia.current?.replaceChildren(clone);
    const altura = caixa.current?.offsetHeight ?? 0;
    setTopo(Math.max(12, Math.min(alvo.rect.top, window.innerHeight - altura - 24)));
  }, [alvo]);
  useEffect(() => { const quadro = requestAnimationFrame(() => setSaltou(true)); return () => cancelAnimationFrame(quadro); }, []);

  // O dedo que ainda está na tela gera um clique logo após a abertura: não vale como "tocar fora".
  const fecharFora = () => { if (Date.now() - abertoEm.current > 350) aoFechar(); };

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Ações do item" onClick={fecharFora} onContextMenu={(e) => e.preventDefault()}
      className={`fixed inset-0 z-[200] select-none ${desfocar ? "bg-black/30 backdrop-blur-md" : ""}`}>
      <div ref={caixa} className="absolute flex flex-col gap-3" style={{ top: topo, left: alvo.rect.left, width: alvo.rect.width }}>
        <div ref={copia} aria-hidden className={`pointer-events-none max-h-[45vh] overflow-hidden rounded-2xl shadow-[0_18px_48px_rgba(0,0,0,0.45)] transition-transform duration-200 ease-out motion-reduce:transition-none ${saltou ? "scale-[1.04]" : "scale-100"}`} />
        <div role="menu" className={`flex flex-wrap gap-2 ${alvo.rect.left + alvo.rect.width / 2 > window.innerWidth * 0.6 ? "justify-end" : ""}`}>
          {itens.map(({ rotulo, icone: Icone, acao, perigo }) => (
            <button key={rotulo} type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); aoFechar(); acao(); }}
              className={`flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-surface-raised px-4 text-sm font-medium shadow-nav ${perigo ? "text-error" : "text-text-primary"}`}>
              {Icone && <Icone size={16} strokeWidth={1.75} />}{rotulo}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
