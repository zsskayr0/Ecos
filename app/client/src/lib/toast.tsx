import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";

/** Aviso curto e passageiro ("Salvo em Notas"). Sem estado de React na origem: qualquer tela chama `avisar()`. */
export type AcaoToast = { rotulo: string; aoClicar: () => void };
type Toast = { mensagem: string; tom: "neutro" | "sucesso" | "erro"; acao?: AcaoToast; chave: number };
type Ouvinte = (toast: Toast | null) => void;
const ouvintes = new Set<Ouvinte>();
let fechar: number | undefined;
let sequencia = 0;

const DURACAO_MS = 2500;
/** Duração da animação de saída (ver `.ecos-aviso` em global.css). */
const SAIDA_MS = 280;
/** Com ação (Desfazer) ou erro, dá tempo de ler e agir; pausa em hover/foco (ver `ToastHost`). */
export const DURACAO_COM_ACAO_MS = 8000;

export function avisar(mensagem: string, tom: Toast["tom"] = "neutro", acao?: AcaoToast): void {
  window.clearTimeout(fechar);
  const toast: Toast = { mensagem, tom, acao, chave: ++sequencia };
  ouvintes.forEach((o) => o(toast));
  fechar = window.setTimeout(() => ouvintes.forEach((o) => o(null)), acao || tom === "erro" ? DURACAO_COM_ACAO_MS : DURACAO_MS);
}

export function ToastHost() {
  // `toast` é o último aviso (continua montado durante a animação de saída); `aberto` diz se ele está entrando/parado ou saindo.
  const [toast, setToast] = useState<Toast | null>(null);
  const [aberto, setAberto] = useState(false);
  const pausado = useRef(false);
  useEffect(() => {
    const ouvinte: Ouvinte = (t) => { if (t) { setToast(t); setAberto(true); } else setAberto(false); };
    ouvintes.add(ouvinte);
    return () => { ouvintes.delete(ouvinte); };
  }, []);
  // Terminada a animação de saída, o aviso sai da árvore.
  useEffect(() => {
    if (aberto || !toast) return;
    const t = window.setTimeout(() => setToast(null), SAIDA_MS);
    return () => window.clearTimeout(t);
  }, [aberto, toast]);
  // Hover/foco pausa o fechamento; ao soltar, dá mais um tempo.
  const pausar = () => { pausado.current = true; window.clearTimeout(fechar); };
  const retomar = () => {
    pausado.current = false;
    window.clearTimeout(fechar);
    fechar = window.setTimeout(() => ouvintes.forEach((o) => o(null)), DURACAO_MS);
  };
  // Arrastar para o lado (ou para cima) dispensa o aviso, como no selo de sincronização.
  const [arraste, setArraste] = useState<{ x: number; y: number; solto: boolean } | null>(null);
  const toque = useRef<{ id: number; x0: number; y0: number; moveu: boolean } | null>(null);
  useEffect(() => { setArraste(null); toque.current = null; }, [toast?.chave]);
  if (!toast) return null;
  const erro = toast.tom === "erro";
  const dispensar = () => { setAberto(false); setToast(null); window.clearTimeout(fechar); };
  const aoPressionar = (e: React.PointerEvent<HTMLDivElement>) => { toque.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moveu: false }; };
  const aoMover = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = toque.current;
    if (!t || t.id !== e.pointerId) return;
    const dx = e.clientX - t.x0, dy = Math.min(0, e.clientY - t.y0);
    if (!t.moveu) {
      if (Math.hypot(dx, dy) < 6) return;
      t.moveu = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pausar();
    }
    setArraste({ x: dx, y: dy, solto: false });
  };
  const aoSoltar = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = toque.current;
    toque.current = null;
    if (!t || !t.moveu) return;
    const dx = e.clientX - t.x0, dy = Math.min(0, e.clientY - t.y0);
    if (Math.abs(dx) > 70 || dy < -28) {
      const lateral = Math.abs(dx) > Math.abs(dy);
      setArraste({ x: lateral ? Math.sign(dx) * 400 : dx, y: lateral ? 0 : -120, solto: true });
      window.setTimeout(dispensar, 180);
    } else { setArraste({ x: 0, y: 0, solto: true }); retomar(); }
    window.addEventListener("click", (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
  };
  return (
    <div
      aria-live={erro ? "assertive" : "polite"}
      role={erro ? "alert" : "status"}
      key={toast.chave}
      onPointerDown={aoPressionar} onPointerMove={aoMover} onPointerUp={aoSoltar} onPointerCancel={aoSoltar}
      onMouseEnter={toast.acao ? pausar : undefined}
      onMouseLeave={toast.acao ? retomar : undefined}
      onFocus={toast.acao ? pausar : undefined}
      onBlur={toast.acao ? retomar : undefined}
      data-estado={aberto ? "aberto" : "saindo"}
      style={{ touchAction: "none", pointerEvents: aberto ? undefined : "none", transform: `translateX(calc(-50% + ${arraste?.x ?? 0}px)) translateY(${arraste?.y ?? 0}px)`, opacity: arraste ? Math.max(0.2, 1 - Math.hypot(arraste.x, arraste.y) / 220) : 1, transition: arraste?.solto ? "transform 180ms ease-out, opacity 180ms ease-out" : undefined }}
      className={`ecos-aviso fixed left-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[150] flex min-h-9 w-max max-w-[calc(100vw-2rem)] select-none items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold shadow-nav backdrop-blur-md ${toast.tom === "sucesso" ? "border-success/50 bg-surface-1/95 text-success" : erro ? "border-error/50 bg-surface-1/95 text-error" : "border-steel-500/40 bg-surface-1/95 text-text-primary"}`}
    >
      {toast.tom === "sucesso" && <CheckCircle2 size={15} aria-hidden />}
      {erro && <AlertCircle size={15} aria-hidden />}
      <span className="min-w-0 whitespace-nowrap">{toast.mensagem}</span>
      {toast.acao && (
        <button
          type="button"
          className="-mr-2 ml-1 min-h-8 rounded-full px-3 font-semibold underline underline-offset-2 hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={() => { toast.acao?.aoClicar(); setAberto(false); window.clearTimeout(fechar); }}
        >
          {toast.acao.rotulo}
        </button>
      )}
    </div>
  );
}
