import { useState, type DragEvent } from "react";

export const trazArquivos = (e: { dataTransfer: DataTransfer | null }) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** Propriedades de um lugar que recebe arquivos de fora. O alvo mais de dentro fica com o evento. */
export function propsDeSoltar(aoSoltar: (arquivos: File[]) => void, aoEntrar: (sobre: boolean) => void) {
  const sobre = (e: DragEvent) => {
    if (!trazArquivos(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    aoEntrar(true);
  };
  return {
    onDragEnter: sobre,
    onDragOver: sobre,
    onDragLeave: (e: DragEvent) => {
      // Passar de um filho para outro não é sair.
      if (trazArquivos(e) && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) aoEntrar(false);
    },
    onDrop: (e: DragEvent) => {
      if (!trazArquivos(e)) return;
      e.preventDefault();
      e.stopPropagation();
      aoEntrar(false);
      const arquivos = Array.from(e.dataTransfer.files);
      if (arquivos.length) aoSoltar(arquivos);
    },
  };
}

/** Vários alvos parecidos numa tela (cartões, linhas): `alvo(id, fn)` dá as propriedades e `sobre` diz qual realçar. */
export function useAlvosDeArquivos() {
  const [sobre, setSobre] = useState<string | null>(null);
  return {
    sobre,
    alvo: (id: string, aoSoltar: (arquivos: File[]) => void) => propsDeSoltar(aoSoltar, (dentro) => setSobre((s) => (dentro ? id : s === id ? null : s))),
  };
}
