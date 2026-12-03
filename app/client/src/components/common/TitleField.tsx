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
 * Título de uma linha lógica que quebra na tela em vez de cortar (o `<input>` cortava "Evergarden: Auditoria técnica,
 * direção d" sem reticências). Enter não cria linha; quebras coladas viram espaço. Cresce com o texto e com a largura.
 */
export function TituloQuebravel({ value, onChange, onBlur, placeholder, ariaLabel, className }: { value: string; onChange: (v: string) => void; onBlur?: () => void; placeholder: string; ariaLabel: string; className: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ajustar = () => { el.style.height = "auto"; el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`; };
    ajustar();
    const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(ajustar) : null;
    obs?.observe(el);
    return () => obs?.disconnect();
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\r?\n/g, " "))}
      onBlur={onBlur}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); else tabParaCorpo(e); }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={`${className} block resize-none overflow-hidden`}
    />
  );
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
