import { useState, type MouseEvent } from "react";
import { Archive, CalendarDays, CheckCircle2, Circle, Flag, Folder, Link2, StickyNote } from "lucide-react";
import { useIsMobile } from "@/lib/use-viewport";
import { ColunasGrade, ConteudoNotaGrade } from "./ConteudoNotaGrade";
import { CLASSE_ITEM_ARQUIVADO, CLASSE_TITULO_ARQUIVADO } from "@/lib/aparencia-arquivada";
import { AvatarUsuario } from "@/components/common/AvatarUsuario";
import { TempoEdicao } from "@/components/common/TempoEdicao";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { anexosDaNota, previewDaNota } from "@/lib/note-media";
import type { FeedItem, Nota, Tarefa } from "@/lib/types";
import { CLASSE_PRIORIDADE, ROTULO_PRIORIDADE, caminhoDoItem, nomeDaPasta, pastaDoItem, prazoDaTarefa, tagsDoItem } from "./util";

const BLOCO =
  "group flex aspect-[5/4] w-full min-w-0 max-w-full flex-col break-words gap-2.5 overflow-hidden rounded-xl border border-border bg-surface-1 p-3.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition-all hover:border-steel-500/60 hover:shadow-[0_4px_12px_rgba(0,0,0,0.14)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400";

function Tags({ item }: { item: FeedItem }) {
  const tags = tagsDoItem(item);
  if (!tags.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {tags.slice(0, 2).map((t) => (
        <span key={t} className="shrink-0 rounded-md bg-surface-3 px-1.5 py-0.5 text-[11px] text-text-secondary">#{t}</span>
      ))}
      {tags.length > 2 && <span className="shrink-0 text-[11px] text-text-muted">+{tags.length - 2}</span>}
    </span>
  );
}

function Rodape({ item }: { item: FeedItem }) {
  return (
    <span className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-text-muted">
      <AvatarUsuario usuarioId={item.dono.id} nome={item.dono.nome} corFundo={item.origemEquipe?.cor} tamanho={20} />
      <span className="flex min-w-0 items-center gap-2">
        {item.tipo === "nota" && item.contagemLinksEntrada > 0 && <span className="flex shrink-0 items-center gap-1" title="Links de entrada"><Link2 size={13} strokeWidth={1.75} />{item.contagemLinksEntrada}</span>}
        {item.atualizadoEm ? <TempoEdicao iso={item.atualizadoEm} className="truncate" /> : null}
      </span>
    </span>
  );
}

function BlocoNota({ nota, flexivel, estreita }: { nota: Nota; flexivel: boolean; estreita: boolean }) {
  const abrir = useAbrirDocumento();
  const [erroImagem, setErroImagem] = useState<string | null>(null);
  const imagem = anexosDaNota(nota.corpo ?? "", nota.id).find((a) => a.imagem);
  const capa = imagem && imagem.url !== erroImagem ? imagem : null;
  const preview = nota.corpo ? previewDaNota(nota.corpo, nota.id, 480) : nota.preview;

  return (
    <button type="button" onClick={(e) => abrir(caminhoDoItem(nota), e)} className={`${BLOCO} ${estreita ? "!aspect-auto min-h-[170px]" : "!aspect-[4/5]"} !gap-2.5 !rounded-[24px] !border-transparent !bg-surface-1 !p-[22px] !shadow-[0_10px_28px_-6px_rgba(70,50,30,0.14),0_1px_3px_rgba(70,50,30,0.06)] hover:!shadow-[0_14px_34px_-6px_rgba(70,50,30,0.22),0_1px_3px_rgba(70,50,30,0.08)] ${nota.arquivada ? CLASSE_ITEM_ARQUIVADO : ""}`}>
      {capa && <img src={capa.url} alt="" loading="lazy" onError={() => setErroImagem(capa.url)} className="-mx-[22px] -mt-[22px] mb-1 h-24 w-[calc(100%+44px)] max-w-none shrink-0 object-cover" />}
      <ConteudoNotaGrade titulo={nota.titulo} preview={preview} revisada={!!nota.ultimaRevisaoEm} flexivel={flexivel} estreita={estreita} comCapa={!!capa} />
    </button>
  );
}

function BlocoTarefa({ tarefa, estreita }: { tarefa: Tarefa; estreita: boolean }) {
  const abrir = useAbrirDocumento();
  const concluida = tarefa.status === "concluida";
  const arquivada = tarefa.status === "arquivada";
  const prazo = prazoDaTarefa(tarefa);
  const StatusIcone = arquivada ? Archive : concluida ? CheckCircle2 : Circle;
  const statusRotulo = arquivada ? "Arquivada" : concluida ? "Concluída" : "A fazer";
  const statusClasse = arquivada ? "text-text-muted" : concluida ? "text-success" : "text-text-secondary";
  return (
    <button type="button" onClick={(e) => abrir(caminhoDoItem(tarefa), e)} className={`${BLOCO} ${estreita ? "!aspect-auto" : ""} ${arquivada ? CLASSE_ITEM_ARQUIVADO : ""}`}>
      <span className="flex items-center gap-1.5 text-[11px] font-medium">
        <span className={`flex shrink-0 items-center gap-1 rounded-md border border-border px-1.5 py-0.5 ${statusClasse}`}><StatusIcone size={12} strokeWidth={1.75} />{statusRotulo}</span>
        <span className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 ${CLASSE_PRIORIDADE[tarefa.prioridade]}`}><Flag size={11} strokeWidth={1.75} />{ROTULO_PRIORIDADE[tarefa.prioridade]}</span>
      </span>
      <span className={`line-clamp-3 font-body text-[15px] font-semibold leading-snug ${arquivada ? CLASSE_TITULO_ARQUIVADO : concluida ? "text-text-muted line-through" : "text-text-primary"}`}>{tarefa.titulo || "Sem título"}</span>
      {(prazo || pastaDoItem(tarefa)) && (
        <span className="flex min-w-0 flex-col gap-1 text-xs text-text-secondary">
          {prazo && <span className="flex items-center gap-1.5"><CalendarDays size={13} strokeWidth={1.75} className="shrink-0 text-text-muted" /><span className="font-mono-value">{prazo.texto}</span></span>}
          {pastaDoItem(tarefa) && <span className="flex min-w-0 items-center gap-1.5"><Folder size={13} strokeWidth={1.75} className="shrink-0 text-text-muted" /><span className="truncate">{nomeDaPasta(pastaDoItem(tarefa)!)}</span></span>}
        </span>
      )}
      <Tags item={tarefa} />
      <Rodape item={tarefa} />
    </button>
  );
}

/** Visualização em grade: blocos de tamanho igual, tantos por linha quantos couberem — como uma galeria do Notion. */
export function GradeItens({ flexivel = false, itens, selecionados = new Set(), onSelecionar, saindo = new Set(), entrando = new Set() }: { flexivel?: boolean; itens: FeedItem[]; selecionados?: Set<string>; onSelecionar?: (event: MouseEvent, item: FeedItem, ordem: FeedItem[]) => boolean; saindo?: Set<string>; entrando?: Set<string> }) {
  // No celular os visuais são trocados: o Board vira as duas colunas e a Grade, a coluna única de alturas livres.
  const celular = useIsMobile();
  const estreita = celular && flexivel;
  const livre = celular ? !flexivel : flexivel;
  const cartoes = itens.map((item) => <div key={`${item.tipo}-${item.id}`} onClickCapture={(e) => { onSelecionar?.(e, item, itens); }} className={`min-w-0 ${livre ? "mb-3 break-inside-avoid" : ""} ${saindo.has(`${item.tipo}:${item.id}`) ? "ecos-item-sai pointer-events-none" : entrando.has(`${item.tipo}:${item.id}`) ? "ecos-item-entra" : ""} ${selecionados.has(`${item.tipo}:${item.id}`) ? "rounded-xl ring-2 ring-steel-400 ring-offset-2 ring-offset-base" : ""}`}>{item.tipo === "nota" ? <BlocoNota nota={item} flexivel={livre} estreita={estreita} /> : <BlocoTarefa tarefa={item} estreita={estreita} />}</div>);
  if (estreita) return <ColunasGrade filhos={cartoes} />;
  return (
    <div className={livre ? "[&_button]:!aspect-auto" : "grid gap-3"} style={livre ? { columnWidth: "240px", columnGap: "0.75rem" } : { gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
      {cartoes}
    </div>
  );
}
