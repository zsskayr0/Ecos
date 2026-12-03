import { memo } from "react";
import { CalendarClock, CircleCheck, Circle, FileText, Globe, Hash, Paperclip, StickyNote, type LucideIcon } from "lucide-react";

import type { DensidadeCartao, NoCanvas, Tamanho } from "./tipos";

export interface AcaoCartao { rotulo: string; icone: LucideIcon; acao: () => void }

const ICONE: Record<NoCanvas["tipo"], LucideIcon> = { nota: StickyNote, tarefa: Circle, tag: Hash, arquivo: Paperclip, evento: CalendarClock, link: Globe };
const ROTULO: Record<NoCanvas["tipo"], string> = { nota: "Nota", tarefa: "Tarefa", tag: "Tag", arquivo: "Arquivo", evento: "Evento", link: "Link externo" };

interface Props {
  no: NoCanvas;
  tamanho: Tamanho;
  densidade: DensidadeCartao;
  grau: number;
  brilho: number;
  selecionado: boolean;
  apagado: boolean;
  /** Mostra as portas de ligação (quem usa o Canvas pode desligar, ex.: leitura). */
  portas: boolean;
  registrar: (id: string, el: HTMLDivElement | null) => void;
  /** Item central do modo foco (destaque maior). */
  centro?: boolean;
  /** Botões no próprio cartão (ver onde está, abrir…). */
  acoes?: AcaoCartao[];
}

/** Cartão do Canvas. A posição é escrita pelo motor (transform); aqui só conteúdo e estado visual. */
export const CartaoCanvas = memo(function CartaoCanvas({ no, tamanho, densidade, grau, brilho, selecionado, apagado, portas, registrar, centro = false, acoes }: Props) {
  const concluida = no.tipo === "tarefa" && no.status === "concluida";
  const Icone = no.tipo === "tarefa" && concluida ? CircleCheck : no.tipo === "arquivo" && /\.(md|txt|pdf|docx?)$/i.test(no.titulo) ? FileText : ICONE[no.tipo];
  const pasta = no.pasta ? no.pasta.split("/").pop() : no.pasta === "" ? (no.nomeRaiz ?? no.nomeEspaco ?? "Raiz") : null;
  return (
    <div
      ref={(el) => registrar(no.id, el)}
      className="ecos-canvas-cartao"
      data-canvas-cartao={no.id}
      data-tipo={no.tipo}
      data-densidade={densidade}
      data-brilho={brilho > 0 ? undefined : "0"}
      data-selecionado={selecionado || undefined}
      data-apagado={apagado || undefined}
      data-concluida={concluida || undefined}
      data-centro={centro || undefined}
      style={{ width: tamanho.w, height: tamanho.h, ["--brilho" as string]: brilho.toFixed(3) }}
      role="button"
      aria-label={`${ROTULO[no.tipo]}: ${no.titulo}${grau ? `, ${grau} ${grau === 1 ? "conexão" : "conexões"}` : ""}`}
      aria-pressed={selecionado}
    >
      <div className="ecos-canvas-cartao__halo" aria-hidden />
      {/* Alça: o cartão só se move arrastando por aqui. */}
      <span className="ecos-canvas-alca--cartao" data-canvas-alca title="Arrastar para mover" aria-hidden><i /><i /><i /></span>
      <div className="ecos-canvas-cartao__corpo">
        <div className="ecos-canvas-cartao__linha">
          <Icone size={no.tipo === "tag" ? 13 : 14} className="ecos-canvas-cartao__icone" aria-hidden />
          <span className="ecos-canvas-cartao__titulo" title={no.titulo}>{no.tipo === "tag" ? no.titulo.replace(/^#/, "") : no.titulo || "Sem título"}</span>
          {!!acoes?.length && (
            // data-canvas-ui: o motor não trata o clique como arrasto/seleção do cartão.
            <span className="ecos-canvas-cartao__acoes" data-canvas-ui>
              {acoes.map(({ rotulo, icone: I, acao }) => (
                <button key={rotulo} type="button" className="ecos-canvas-cartao__acao" aria-label={`${rotulo}: ${no.titulo}`} title={rotulo}
                  onClick={(e) => { e.stopPropagation(); acao(); }}><I size={13} strokeWidth={1.9} /></button>
              ))}
            </span>
          )}
        </div>
        {densidade === "completo" && no.tipo !== "tag" && (
          <div className="ecos-canvas-cartao__meta">
            {pasta && <span>{pasta}</span>}
            {no.detalhe && <span>{pasta ? "· " : ""}{no.detalhe}</span>}
            {grau > 0 && <span className="ecos-canvas-cartao__grau">{grau} {grau === 1 ? "ligação" : "ligações"}</span>}
          </div>
        )}
      </div>
      {portas && (["esq", "dir", "cima", "baixo"] as const).map((lado) => (
        <span key={lado} className="ecos-canvas-porta" data-lado={lado} data-canvas-porta={no.id} aria-hidden />
      ))}
    </div>
  );
});
