import { createContext } from "react";

/**
 * Celular, nota nova: o cabeçalho é do `FormShell`, mas título e ícones pertencem ao `NoteForm` (que guarda o rascunho).
 * O shell oferece os dois encaixes e o estado "título em edição" (que expande o título e recolhe os ícones).
 */
export interface CabecalhoCaptura {
  slotTitulo: HTMLElement | null;
  slotAcoes: HTMLElement | null;
  tituloAtivo: boolean;
  setTituloAtivo: (ativo: boolean) => void;
}

export const CabecalhoCapturaContext = createContext<CabecalhoCaptura | null>(null);
