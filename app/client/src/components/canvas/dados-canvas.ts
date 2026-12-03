import type { GraficoCanvasDados, NoGraficoCanvas } from "@/lib/api";
import { pastaDoArquivo } from "@/lib/caminho-item";
import type { ArestaCanvas, NoCanvas } from "./tipos";

/** Converte o `/grafico` do servidor para o formato do Canvas. */
export function canvasDoGrafico(dados: GraficoCanvasDados, nomeEspaco: (espaco: string | null) => string | undefined): { nos: NoCanvas[]; arestas: ArestaCanvas[] } {
  const nos: NoCanvas[] = dados.nos.map((n: NoGraficoCanvas) => ({
    id: n.id,
    tipo: n.tipo,
    titulo: n.titulo,
    espaco: n.espaco,
    nomeEspaco: nomeEspaco(n.espaco),
    pasta: n.tipo === "tag" || n.tipo === "evento" ? null : n.pasta !== undefined ? (n.pasta ?? "") : (pastaDoArquivo(n.caminho ?? "") ?? ""),
    status: n.status,
    atualizadoEm: n.atualizado_em ?? null,
    caminho: n.tipo === "arquivo" ? n.caminho ?? null : null,
    detalhe: n.tipo === "tarefa" ? (n.status === "concluida" ? "Concluída" : null) : n.tipo === "arquivo" ? detalheArquivo(n.titulo, n.tamanho) : null,
  }));
  return { nos, arestas: dados.arestas.map((a) => ({ origem: a.origem, destino: a.destino, tipo: a.tipo })) };
}

function detalheArquivo(nome: string, bytes: number | null | undefined): string {
  const ext = nome.includes(".") ? nome.split(".").pop()!.toUpperCase() : "Arquivo";
  if (bytes === null || bytes === undefined) return ext;
  const t = bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1).replace(".", ",")} MB`;
  return `${ext} · ${t}`;
}

/** Rota que abre o item (arquivo abre no visualizador); tag não tem tela própria aqui (`null`). */
export function rotaDoNoCanvas(no: NoCanvas): string | null {
  if (no.tipo === "arquivo" && no.caminho) return `/media/ver?a=${encodeURIComponent(no.caminho)}&e=${encodeURIComponent(no.espaco ?? "pessoal")}`;
  if (no.tipo === "nota") return `/notas/nota/${no.id}`;
  if (no.tipo === "tarefa") return `/tarefa/${no.id}`;
  if (no.tipo === "evento") return "/eventos";
  return null;
}
