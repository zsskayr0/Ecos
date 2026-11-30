import { useLayoutEffect, useRef, useState } from "react";

const ALTURA_RECOLHIDO = 36;
const ALTURA_EXPANDIDO_MIN = 96;
const CURVA = "cubic-bezier(.25,.46,.45,.94)";

/**
 * Título da nota no cabeçalho (celular). Recolhido, é uma linha só; ao focar, o espaço se expande com animação para caber
 * o título inteiro (o resto da tela é desfocado por `VeuTitulo` e os ícones do cabeçalho recolhem). Enter confirma.
 */
export function CampoTituloNota({ value, onChange, placeholder = "Título da nota", ariaLabel = "Título da nota", ativo, aoAtivar, autoFocus = false }: {
  value: string;
  onChange: (valor: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  ativo: boolean;
  aoAtivar: (ativo: boolean) => void;
  autoFocus?: boolean;
}) {
  const campo = useRef<HTMLTextAreaElement>(null);
  const [altura, setAltura] = useState(ALTURA_RECOLHIDO);

  // Altura final do título aberto, medida na largura real do campo. Refaz se a largura ou a fonte mudarem depois (senão a altura erra e se corrige em dois tempos).
  useLayoutEffect(() => {
    const el = campo.current;
    if (!el) return;
    if (!ativo) { setAltura(ALTURA_RECOLHIDO); return; }
    const medir = () => {
      const anterior = el.style.height;
      el.style.height = "auto";
      const cheio = el.scrollHeight;
      el.style.height = anterior;
      setAltura(Math.min(Math.max(cheio, ALTURA_EXPANDIDO_MIN), 220));
    };
    medir();
    let largura = el.clientWidth;
    const obs = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (el.clientWidth !== largura) { largura = el.clientWidth; medir(); } });
    obs?.observe(el);
    let vivo = true;
    void document.fonts?.ready.then(() => { if (vivo) medir(); });
    return () => { vivo = false; obs?.disconnect(); };
  }, [ativo, value]);

  // O foco automático nativo se perde quando a tela entra animada: foca ao montar e insiste enquanto a entrada termina.
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const focar = () => {
      const el = campo.current;
      if (!el) return;
      const atual = document.activeElement;
      if (atual === el || (atual && atual !== document.body)) return;
      el.focus({ preventScroll: true });
    };
    focar();
    const timers = [80, 250, 500].map((ms) => window.setTimeout(focar, ms));
    return () => timers.forEach(window.clearTimeout);
  }, [autoFocus]);

  // Recolhido, o título cabe numa linha só: arrastar para o lado desliza o texto para ver o que ficou escondido; um toque (sem arrastar) edita.
  const gesto = useRef<{ x: number; rolagem: number; moveu: boolean; id: number } | null>(null);
  // Ao abrir, o texto quebra em várias linhas: a rolagem lateral do arrasto precisa voltar ao início.
  useLayoutEffect(() => {
    gesto.current = null;
    const el = campo.current;
    if (!el) return;
    if (!ativo) return;
    // O navegador rola o campo até o cursor ao focar (no celular, depois do layout): zera de novo enquanto a animação roda.
    const zerar = () => { el.scrollLeft = 0; el.scrollTop = 0; };
    zerar();
    const timers = [30, 120, 320].map((ms) => window.setTimeout(zerar, ms));
    return () => timers.forEach(window.clearTimeout);
  }, [ativo]);
  function aoPressionar(e: React.PointerEvent<HTMLTextAreaElement>) {
    if (ativo) return;
    gesto.current = { x: e.clientX, rolagem: e.currentTarget.scrollLeft, moveu: false, id: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }
  function aoMover(e: React.PointerEvent<HTMLTextAreaElement>) {
    const g = gesto.current;
    if (!g || ativo) return;
    const dx = e.clientX - g.x;
    if (!g.moveu && Math.abs(dx) < 6) return;
    g.moveu = true;
    e.currentTarget.scrollLeft = g.rolagem - dx;
  }
  function aoSoltar(e: React.PointerEvent<HTMLTextAreaElement>) {
    const g = gesto.current;
    gesto.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (g && !g.moveu && !ativo) e.currentTarget.focus({ preventScroll: true });
  }

  return (
    <div className="overflow-hidden" style={{ height: altura, transition: `height 420ms ${CURVA}` }}>
      <textarea
        ref={campo}
        onPointerDown={aoPressionar}
        onPointerMove={aoMover}
        onPointerUp={aoSoltar}
        onPointerCancel={() => { gesto.current = null; }}
        onMouseDown={(e) => { if (!ativo) e.preventDefault(); }}
        style={{ height: altura, ...(ativo ? {} : { touchAction: "pan-y", cursor: "grab" }) }}
        rows={1}
        wrap={ativo ? "soft" : "off"}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
        onFocus={() => aoAtivar(true)}
        onBlur={() => aoAtivar(false)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        enterKeyHint="done"
        className="block w-full min-w-0 resize-none overflow-hidden border-0 bg-transparent py-1 font-display text-xl leading-7 text-text-primary caret-steel-300 [outline:none!important] [box-shadow:none!important] placeholder:text-text-muted"
      />
    </div>
  );
}

/** Desfoca o conteúdo abaixo do cabeçalho enquanto o título é editado; tocar nele confirma o título. */
export function VeuTitulo({ ativo, absoluto = false }: { ativo: boolean; absoluto?: boolean }) {
  return (
    <div
      aria-hidden
      onPointerDown={(e) => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur?.(); }}
      className={`${absoluto ? "absolute" : "fixed"} inset-0 z-20 bg-base/40 backdrop-blur-md transition-opacity duration-[420ms] ease-out motion-reduce:transition-none`}
      style={{ opacity: ativo ? 1 : 0, pointerEvents: ativo ? "auto" : "none" }}
    />
  );
}
