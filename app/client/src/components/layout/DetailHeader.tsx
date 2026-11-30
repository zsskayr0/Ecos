import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";

export const DETAIL_ACTION = "flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 disabled:opacity-40";

/** Shared safe-area header; its measured height keeps floating editors below it. */
export function DetailHeader({ onBack, actions, titulo, recolher = false }: { onBack: () => void; actions?: ReactNode; /** Conteúdo ao lado da seta de voltar (ex.: título editável). */ titulo?: ReactNode; /** Recolhe os ícones da direita (com animação), p.ex. enquanto o título é editado. */ recolher?: boolean }) {
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = header.current;
    const page = element?.closest<HTMLElement>(".ecos-detail-page");
    if (!element || !page) return;
    const measure = () => page.style.setProperty("--ecos-editor-sticky-top", `${element.getBoundingClientRect().height + 12}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element, { box: "border-box" });
    return () => { observer.disconnect(); page.style.removeProperty("--ecos-editor-sticky-top"); };
  }, []);

  return <header ref={header} className="ecos-detail-header sticky top-0 z-30 flex items-start justify-between gap-0.5 border-b border-border bg-base" aria-label="Ações do documento">
    <button type="button" onClick={onBack} aria-label="Voltar" title="Voltar" className={`${DETAIL_ACTION} -ml-3 !min-w-9 !px-2.5 text-text-secondary`}><ChevronLeft size={20} /></button>
    {titulo && <div className="min-w-0 flex-1">{titulo}</div>}
    <div {...(recolher ? ({ inert: "" } as object) : {})} aria-hidden={recolher || undefined} className={`flex items-center gap-0 [&_button]:!min-w-9 [&_button]:!px-2 transition-opacity duration-[300ms] ease-out motion-reduce:transition-none sm:gap-1 ${recolher ? "pointer-events-none absolute right-0 top-0" : "shrink-0"}`} style={{ opacity: recolher ? 0 : 1 }}><span data-slot-modo-editor className="flex items-center gap-1 empty:hidden" />{actions}</div>
  </header>;
}
