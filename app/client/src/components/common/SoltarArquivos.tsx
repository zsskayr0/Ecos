import { useEffect, useRef, useState, type ReactNode } from "react";
import { FileUp } from "lucide-react";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { propsDeSoltar } from "@/lib/soltar-arquivos";
import { useAppUI } from "@/lib/ui-context";
import type { TipoConversao } from "@/lib/converter-arquivo";

/** Botão "Importar" do cabeçalho: escolhe arquivos e entrega à `SoltarArquivos` da tela por este evento. */
export const EVENTO_IMPORTAR_NOTAS = "ecos:importar-notas";

/** A tela inteira recebe arquivos de fora, que viram nota ou tarefa (conforme a tela) na pasta aberta. */
export function SoltarArquivos({ tipo, pasta, espaco, children, className }: { tipo: TipoConversao; pasta?: string; espaco?: string; children: ReactNode; className?: string }) {
  const { espacoAtivo } = useAppUI();
  const receber = useReceberArquivos();
  const [sobre, setSobre] = useState(false);
  const soltar = useRef((_lista: File[]) => {});
  soltar.current = (lista) => void receber(lista, { tipo, pasta, espaco: espaco ?? espacoAtivo });

  useEffect(() => {
    if (tipo !== "nota") return;
    const ouvir = (e: Event) => { const lista = (e as CustomEvent<File[]>).detail; if (lista?.length) soltar.current(lista); };
    window.addEventListener(EVENTO_IMPORTAR_NOTAS, ouvir);
    return () => window.removeEventListener(EVENTO_IMPORTAR_NOTAS, ouvir);
  }, [tipo]);

  return <div className={`relative ${className ?? ""}`} {...propsDeSoltar((lista) => soltar.current(lista), setSobre)}>
    {children}
    {sobre && <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-steel-400 bg-surface-1/85 backdrop-blur-sm">
      <p className="flex items-center gap-2 text-sm font-medium text-text-primary"><FileUp size={18} />Solte para criar {tipo === "nota" ? "nota" : "tarefa"}{pasta ? " nesta pasta" : ""}</p>
    </div>}
  </div>;
}

/** Abre o seletor de arquivos (.md, .docx) e importa cada um como nota na tela aberta. */
export function BotaoImportarNotas() {
  const entrada = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" onClick={() => entrada.current?.click()} title="Importar arquivos .md ou .docx como notas" aria-label="Importar arquivos .md ou .docx como notas" className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-2 hover:text-text-primary max-sm:h-9 max-sm:w-9 max-sm:justify-center max-sm:px-0"><FileUp size={16} /><span className="max-sm:hidden">Importar</span></button>
    <input ref={entrada} type="file" multiple accept=".md,.markdown,.docx,text/markdown" className="hidden" aria-hidden tabIndex={-1}
      onChange={(e) => { const lista = Array.from(e.target.files ?? []); e.target.value = ""; if (lista.length) window.dispatchEvent(new CustomEvent(EVENTO_IMPORTAR_NOTAS, { detail: lista })); }} />
  </>;
}
