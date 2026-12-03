import { ArrowUpRight, Crosshair } from "lucide-react";

import { pedirIr } from "@/lib/ir-para";
import type { AcaoMenuCanvas } from "./CanvasEcos";
import { rotaDoNoCanvas } from "./dados-canvas";
import type { LadoFoco } from "./layout";
import type { NoCanvas } from "./tipos";

/** Abre o item (link externo vai numa aba nova). */
export function abrirNoCanvas(no: NoCanvas, navegar: (rota: string) => void) {
  if (no.tipo === "link" && no.caminho) { window.open(no.caminho, "_blank", "noopener"); return; }
  const r = rotaDoNoCanvas(no);
  if (r) navegar(r);
}

/**
 * Ações da barra flutuante no modo foco, iguais às da tela de Conexões: "Ver onde está" abre o documento em que o
 * link está escrito e rola até ele (quem me menciona → texto dele; o que eu menciono e links externos → meu texto);
 * "Abrir" abre o item.
 */
export function acoesDeConexao(no: NoCanvas, lado: LadoFoco | "centro" | null, centro: NoCanvas | undefined, abrir: (no: NoCanvas) => void): AcaoMenuCanvas[] {
  const acoes: AcaoMenuCanvas[] = [];
  if (centro && lado === "entrada" && (no.tipo === "nota" || no.tipo === "tarefa")) {
    acoes.push({ rotulo: "Ver onde está", icone: Crosshair, acao: () => { pedirIr(no.id, { wikilink: centro.titulo }); abrir(no); } });
  } else if (centro && lado === "externos" && no.caminho) {
    acoes.push({ rotulo: "Ver onde está", icone: Crosshair, acao: () => { pedirIr(centro.id, { url: no.caminho! }); abrir(centro); } });
  } else if (centro && lado === "saida" && (no.tipo === "nota" || no.tipo === "tarefa" || no.tipo === "arquivo")) {
    acoes.push({ rotulo: "Ver onde está", icone: Crosshair, acao: () => { pedirIr(centro.id, { wikilink: no.tipo === "arquivo" ? no.caminho ?? no.titulo : no.titulo }); abrir(centro); } });
  }
  if (rotaDoNoCanvas(no) || (no.tipo === "link" && no.caminho)) acoes.push({ rotulo: "Abrir", icone: ArrowUpRight, acao: () => abrir(no) });
  return acoes;
}

/** Links externos do item como cartões (URL em `caminho`), ligados a ele. */
export function nosDeLinksExternos(centro: string, externos: { url: string; titulo: string; dominio?: string }[]) {
  const nos: NoCanvas[] = externos.map((e) => ({ id: `link:${e.url}`, tipo: "link", titulo: e.titulo, espaco: null, pasta: null, caminho: e.url, detalhe: e.dominio ?? null }));
  return { nos, arestas: nos.map((n) => ({ origem: centro, destino: n.id, tipo: "wikilink" as const })) };
}
