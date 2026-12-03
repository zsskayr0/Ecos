import { useEffect, useRef, useState, type ReactNode } from "react";

/** Itens montados de cada vez. A primeira tela costuma mostrar bem menos que isso. */
export const PASSO_JANELA = 60;
/** Antecedência: os próximos itens entram quando o fim da lista está a esta distância da área visível. */
const ANTECEDENCIA_PX = 1200;

function rolagemDe(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/**
 * Janela de renderização crescente para listas longas (Notas, Tarefas). Os filtros, a busca e a ordem continuam
 * valendo sobre todos os itens; só o DOM é que recebe os primeiros `PASSO_JANELA` e ganha mais conforme a rolagem
 * chega perto do fim. Antes, abrir a aba Notas montava ~560 cartões (13.500 nós) de uma vez.
 *
 * `reinicio` muda quando a pessoa troca filtro, ordem ou visualização: a janela volta ao começo. Atualizações de dados
 * (um item salvo em outra aba) não mudam a chave, então a rolagem não pula.
 */
export function useJanelaRender(total: number, reinicio: string): { limite: number; sentinela: ReactNode } {
  const semObservador = typeof IntersectionObserver === "undefined";
  const [estado, setEstado] = useState({ reinicio, limite: PASSO_JANELA });
  const limite = estado.reinicio === reinicio ? estado.limite : PASSO_JANELA;
  if (estado.reinicio !== reinicio) setEstado({ reinicio, limite: PASSO_JANELA });
  const ref = useRef<HTMLDivElement>(null);
  const falta = !semObservador && limite < total;

  useEffect(() => {
    const el = ref.current;
    if (!falta || !el) return;
    const io = new IntersectionObserver(
      (entradas) => {
        if (entradas.some((e) => e.isIntersecting)) setEstado((s) => ({ reinicio: s.reinicio, limite: s.limite + PASSO_JANELA * 2 }));
      },
      { root: rolagemDe(el), rootMargin: `${ANTECEDENCIA_PX}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [falta, limite]);

  return {
    limite: semObservador ? Number.POSITIVE_INFINITY : limite,
    sentinela: falta ? <div ref={ref} aria-hidden data-ecos-janela-fim className="h-px w-full" /> : null,
  };
}
