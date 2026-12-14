import { useEffect, useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { guardarNoInbox } from "@/lib/receber-arquivos";
import { propsDeSoltar, trazArquivos } from "@/lib/soltar-arquivos";

/** Enquanto o arquivo está sobre a janela, `dragover` dispara várias vezes por segundo; sem ele, a pessoa saiu. */
const SILENCIO_MS = 400;

/** Vale para a janela toda (desktop): enquanto se arrasta um arquivo de fora mostra o alvo do Inbox e, onde não há
 * alvo, recusa o arquivo em vez de deixar o navegador abri-lo no lugar do app. */
export function ArrastoDeArquivos() {
  const [visivel, setVisivel] = useState(false);
  const [sobre, setSobre] = useState(false);
  const timer = useRef<number>();

  useEffect(() => {
    const esconder = () => { window.clearTimeout(timer.current); setVisivel(false); setSobre(false); };
    // Na captura: os alvos param a propagação.
    const mostrar = (e: DragEvent) => {
      if (!trazArquivos(e)) return;
      setVisivel(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(esconder, SILENCIO_MS);
    };
    // Fora da captura: esconder depois que o alvo já recebeu o drop.
    const soltou = () => window.setTimeout(esconder);
    const recusar = (e: DragEvent) => {
      if (!trazArquivos(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (e.type !== "drop" && e.dataTransfer) e.dataTransfer.dropEffect = "none";
    };
    const eventos = ["dragenter", "dragover", "drop"] as const;
    window.addEventListener("dragenter", mostrar, true);
    window.addEventListener("dragover", mostrar, true);
    window.addEventListener("drop", soltou, true);
    window.addEventListener("dragend", esconder);
    window.addEventListener("blur", esconder);
    eventos.forEach((n) => window.addEventListener(n, recusar));
    return () => {
      window.removeEventListener("dragenter", mostrar, true);
      window.removeEventListener("dragover", mostrar, true);
      window.removeEventListener("drop", soltou, true);
      window.removeEventListener("dragend", esconder);
      window.removeEventListener("blur", esconder);
      eventos.forEach((n) => window.removeEventListener(n, recusar));
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!visivel) return null;
  return (
    <div data-testid="alvo-inbox" {...propsDeSoltar((lista) => void guardarNoInbox(lista), setSobre)}
      className={`fixed bottom-6 left-1/2 z-[205] flex -translate-x-1/2 items-center gap-2 rounded-2xl border-2 border-dashed px-8 py-4 text-sm font-semibold text-text-primary shadow-nav ${sobre ? "border-cyan bg-surface-2" : "border-steel-400 bg-surface-raised"}`}>
      <Inbox size={20} className="pointer-events-none" aria-hidden />
      <span className="pointer-events-none">Soltar no Inbox</span>
    </div>
  );
}
