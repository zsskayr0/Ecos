import type { TipoConversao } from "@/lib/converter-arquivo";

export interface PerguntaDeTipo { nomes: string[]; pasta: string; responder: (tipo: TipoConversao | null) => void }

let ouvinte: ((pergunta: PerguntaDeTipo) => void) | null = null;

export function ouvirPerguntaDeTipo(fn: (pergunta: PerguntaDeTipo) => void): () => void {
  ouvinte = fn;
  return () => { if (ouvinte === fn) ouvinte = null; };
}

/** "Nota ou tarefa?" (o diálogo é o `PerguntaTipoHost`). Sem diálogo montado, desiste. */
export function perguntarTipo(nomes: string[], pasta: string): Promise<TipoConversao | null> {
  return new Promise((resolve) => (ouvinte ? ouvinte({ nomes, pasta, responder: resolve }) : resolve(null)));
}
