import { useEffect, useRef, useState } from "react";
import { ListChecks, StickyNote } from "lucide-react";
import { Dialog } from "@/components/common/Dialog";
import { ouvirPerguntaDeTipo, type PerguntaDeTipo } from "@/lib/pergunta-tipo";
import type { TipoConversao } from "@/lib/converter-arquivo";

export function PerguntaTipoHost() {
  const [pergunta, setPergunta] = useState<PerguntaDeTipo | null>(null);
  const aberta = useRef(false);

  useEffect(() => ouvirPerguntaDeTipo((nova) => {
    if (aberta.current) { nova.responder(null); return; }
    aberta.current = true;
    setPergunta(nova);
  }), []);

  if (!pergunta) return null;
  const responder = (tipo: TipoConversao | null) => {
    aberta.current = false;
    setPergunta(null);
    pergunta.responder(tipo);
  };
  const { nomes, pasta } = pergunta;

  return (
    <Dialog onFechar={() => responder(null)} rotulo="Nota ou tarefa?" className="fixed inset-0 z-[220] flex items-center justify-center bg-black/55 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-surface-1 p-4 shadow-nav">
        <h2 className="font-display text-lg text-text-primary">Nota ou tarefa?</h2>
        <p className="mt-1 truncate text-sm text-text-muted">{nomes.length === 1 ? nomes[0] : `${nomes.length} arquivos`}{pasta ? ` em ${pasta}` : ""}</p>
        <div className="mt-4 flex gap-2">
          <button type="button" autoFocus onClick={() => responder("nota")} className="flex flex-1 flex-col items-center gap-2 rounded-xl border border-border py-4 text-sm font-medium text-text-primary hover:bg-surface-2"><StickyNote size={22} />Nota</button>
          <button type="button" onClick={() => responder("tarefa")} className="flex flex-1 flex-col items-center gap-2 rounded-xl border border-border py-4 text-sm font-medium text-text-primary hover:bg-surface-2"><ListChecks size={22} />Tarefa</button>
        </div>
        <button type="button" onClick={() => responder(null)} className="mt-3 w-full rounded-lg py-2 text-sm text-text-muted hover:bg-surface-2">Cancelar</button>
      </div>
    </Dialog>
  );
}
