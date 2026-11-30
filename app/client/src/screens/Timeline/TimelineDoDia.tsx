import { memo, useMemo, useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { dataLocalISO, diaEMinutosLocais } from "@/lib/agenda-tempo";
import type { TarefaResumo } from "@/lib/api";
import { useAbrirDocumento } from "@/lib/documento-popup";
import type { EventoLocal } from "@/lib/eventos-locais";
import { lerPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { useRefreshBus } from "@/lib/refresh-bus";
import { montarTimeline, ramosDoRegistro, type ItemTimeline } from "@/lib/timeline";
import { SkeletonHoje } from "@/components/common/SkeletonTelas";
import { useDadosDaTimeline } from "./dados";
import { GrupoDia } from "./GrupoDia";
import { LinhaItem, type AcoesItem } from "./LinhaItem";
import "./timeline.css";

const SEM_ACOES: AcoesItem = { onAbrir: () => {}, onConcluir: () => {}, onAdiar: () => {} };

/**
 * Um dia só, no desenho da Timeline (linha, pontos coloridos pela categoria, horário à esquerda), para a aba do dia no
 * celular. Sem rolar para outros dias; a linha é contínua. Com "histórico de atividades" ligado nas configurações,
 * entra também o que foi feito no dia (notas e tarefas criadas, editadas, concluídas), na segunda linha.
 */
function TimelineDoDiaBase({ dia, eventos, concluidas = [], onAbrirEvento }: { dia: string; eventos: EventoLocal[]; /** Tarefas concluídas neste dia (mesmo as agendadas para outro). */ concluidas?: TarefaResumo[]; onAbrirEvento: (e: EventoLocal) => void }) {
  const { versao } = useRefreshBus();
  const navigate = useNavigate();
  const abrirDocumento = useAbrirDocumento();
  const janela = useMemo(() => ({ de: dia, ate: dia }), [dia]);
  const { dados } = useDadosDaTimeline(janela, versao);
  const [fechados, setFechados] = useState<Set<string>>(new Set());
  const alternar = (id: string) => setFechados((f) => { const n = new Set(f); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const comAtividade = useMemo(() => lerPreferenciasAplicativo().agendaAtividadeNoDia, []);

  const itens = useMemo<ItemTimeline[]>(() => {
    if (!dados) return [];
    const dias = montarTimeline({ janela, tarefas: dados.tarefas, eventos, atividades: comAtividade ? dados.atividades : [], agora: new Date() });
    const base = dias.find((d) => d.dia === dia)?.itens ?? [];
    const ids = new Set(base.filter((i) => i.alvo?.tipo === "tarefa").map((i) => i.alvo!.id));
    const extras: ItemTimeline[] = concluidas.filter((t) => !ids.has(t.id) && t.concluida_em).map((t) => ({
      chave: `concluida:${t.id}`, dia, minutos: diaEMinutosLocais(t.concluida_em!).minutos, natureza: "programado", situacao: "concluida", icone: "tarefa", titulo: t.privada ? "Tarefa privada" : t.titulo, alvo: t.privada ? null : { tipo: "tarefa", id: t.id },
    }));
    return [...base, ...extras].sort((a, b) => (a.minutos ?? -1) - (b.minutos ?? -1));
  }, [dados, eventos, concluidas, janela, dia, comAtividade]);

  if (dados === null) return <SkeletonHoje rotulo="Carregando o dia…" className="pt-2" />;
  if (itens.length === 0) return <p className="py-6 text-center text-sm text-text-muted">{dia < dataLocalISO(new Date()) ? "Nada registrado neste dia." : "Nada programado neste dia."}</p>;

  const acoes: AcoesItem = {
    ...SEM_ACOES,
    onAbrir: (item: ItemTimeline, e: MouseEvent<HTMLButtonElement>) => {
      const alvo = item.alvo;
      if (!alvo) return;
      if (alvo.tipo === "evento") {
        const evento = eventos.find((x) => String(x.servidorId ?? x.id) === alvo.id && (!alvo.ocorrencia || x.ocorrencia === alvo.ocorrencia)) ?? eventos.find((x) => String(x.servidorId ?? x.id) === alvo.id);
        if (evento) onAbrirEvento(evento);
      } else if (alvo.tipo === "transacao") abrirDocumento(`/cofre/transacao/${alvo.id}`, e);
      else if (alvo.tipo === "recorrencia") navigate("/cofre/recorrencias");
      else abrirDocumento(`/${alvo.tipo}/${alvo.id}`, e);
    },
  };
  // Separa por categoria; a linha do tempo continua uma só, com um título antes de cada grupo.
  const grupos: { titulo: string; itens: ItemTimeline[] }[] = [
    { titulo: "Eventos", itens: itens.filter((i) => i.natureza !== "registro" && i.situacao !== "concluida" && i.icone === "evento") },
    { titulo: "Tarefas", itens: itens.filter((i) => i.natureza !== "registro" && i.situacao !== "concluida" && (i.icone === "tarefa" || i.icone === "prazo")) },
    { titulo: "Contas a vencer", itens: itens.filter((i) => i.natureza !== "registro" && i.alvo?.tipo === "recorrencia") },
    { titulo: "Lançamentos", itens: itens.filter((i) => i.natureza !== "registro" && i.icone === "transacao" && i.alvo?.tipo !== "recorrencia") },
    { titulo: "Tarefas concluídas", itens: itens.filter((i) => i.natureza !== "registro" && i.situacao === "concluida" && i.icone !== "transacao") },
    { titulo: "Atividade", itens: itens.filter((i) => i.natureza === "registro") },
  ].filter((g) => g.itens.length > 0);
  let indice = 0;
  return (
    <ol aria-label="Timeline do dia" className="relative -mx-3 pt-1">
      {grupos.map((g, n) => {
        const ramos = g.titulo === "Atividade" ? ramosDoRegistro(g.itens) : [];
        return (
          <GrupoDia key={g.titulo} id={g.titulo} rotulo={g.titulo} contagem={g.itens.length} primeiro={n === 0} ultimo={n === grupos.length - 1}
            recolhido={fechados.has(g.titulo)} onAlternar={alternar} trilhoPorLinha={ramos.some((r) => r.porLinha)}>
            {g.itens.map((item, i) => <LinhaItem key={item.chave} item={item} indice={indice++} ramo={ramos[i]} acoes={acoes} compacto />)}
          </GrupoDia>
        );
      })}
    </ol>
  );
}

/** Memoizada: arrastar a aba redesenha a folha a cada quadro, e a lista não precisa acompanhar. */
export const TimelineDoDia = memo(TimelineDoDiaBase);
