import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useIsMobile } from "@/lib/use-viewport";

interface Props {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  className: string;
  autoFocus?: boolean;
  /** Celular: começa com uma linha só (sem a altura mínima de duas) e cresce até a terceira. */
  compacto?: boolean;
}

/**
 * Tab no título vai direto para o corpo (descrição da tarefa, texto da nota), pulando a barra de
 * formatação que fica no meio do caminho. Procura o editor no ancestral mais próximo que tenha um;
 * sem editor editável (pré-visualização, modo simples) o Tab segue o padrão do navegador.
 */
export function tabParaCorpo(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
  for (let no = e.currentTarget.parentElement; no && no !== document.body; no = no.parentElement) {
    const corpo = no.querySelector<HTMLElement>('.cm-content[contenteditable="true"]');
    if (!corpo) continue;
    e.preventDefault();
    corpo.focus();
    return;
  }
}

/**
 * O título fica compacto no desktop, mas no mobile é naturalmente mais
 * longo. Começa com espaço para duas linhas e cresce somente até a terceira
 * para não deslocar o restante do editor de forma inesperada.
 */
export function TitleField({ id, value, onChange, placeholder, ariaLabel, className, autoFocus, compacto }: Props) {
  const mobile = useIsMobile();
  const area = useRef<HTMLTextAreaElement>(null);
  const linha = useRef<HTMLInputElement>(null);

  // O autoFocus nativo se perde quando a tela entra animada ou vem de um popup (principalmente no celular):
  // foca ao montar e insiste enquanto a animação de entrada termina, parando se a pessoa já foi para outro campo.
  useEffect(() => {
    if (!autoFocus) return;
    const campo = () => area.current ?? linha.current;
    const focar = () => {
      const el = campo();
      if (!el || (document.activeElement && document.activeElement !== document.body && document.activeElement !== el)) return;
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      el.select();
    };
    focar();
    const timers = [80, 250, 500].map((ms) => window.setTimeout(focar, ms));
    return () => timers.forEach(window.clearTimeout);
  }, [autoFocus]);

  useLayoutEffect(() => {
    if (!mobile || !area.current) return;
    const campo = area.current;
    campo.style.height = "auto";
    const estilos = getComputedStyle(campo);
    const alturaMaxima = parseFloat(estilos.lineHeight) * 3
      + parseFloat(estilos.paddingTop) + parseFloat(estilos.paddingBottom)
      + parseFloat(estilos.borderTopWidth) + parseFloat(estilos.borderBottomWidth);
    campo.style.height = `${Math.min(campo.scrollHeight, alturaMaxima)}px`;
  }, [mobile, value]);

  if (!mobile) {
    return <input ref={linha} id={id} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={ariaLabel} autoFocus={autoFocus} className={className} onKeyDown={tabParaCorpo} />;
  }

  return (
    <textarea
      ref={area}
      id={id}
      rows={compacto ? 1 : 2}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      onKeyDown={tabParaCorpo}
      className={`${className} ${compacto ? "" : "min-h-[80px]"} max-h-[108px] resize-none overflow-y-auto leading-7`}
    />
  );
}
