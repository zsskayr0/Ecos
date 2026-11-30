import { useMemo, type ReactNode } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, Flag, Maximize2 } from "lucide-react";
import type { TarefaResumo } from "@/lib/api";
import { dataLocalISO, horaLocal, itensDaTarefa, type ItemAgenda } from "@/lib/agenda-tempo";
import { deslocamentoDoMes, primeiroDiaDaSemana } from "@/lib/formato-data";
import type { EventoLocal } from "@/lib/eventos-locais";

/** Pontos de parada da aba do dia (fração da altura da área), do recolhido ao quase cheio. */
const PONTOS = [0, 1, 2];
const ALTURA_RECOLHIDA = 76;

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const SEMANA = ["D", "S", "T", "Q", "Q", "S", "S"];

function corDoItem(i: ItemAgenda): string {
  return i.tipo === "prazo" ? "bg-warning" : i.tipo === "evento" ? "bg-violet" : i.classe.includes("error") ? "bg-error" : "bg-cyan";
}

/**
 * Mês no celular: calendário sem moldura, métricas do mês embaixo e, por cima, uma aba arrastável com o dia marcado
 * (linha do tempo sem grade de horas). Arrastar a aba para o lado troca o dia; arrastar para cima/baixo a abre e fecha.
 */
export function MesCelular({ diaAtual, hoje, itens, eventos, concluidas, mostrarPrazos, marcado, acoes, onAbrirDia, titulo }: {
  diaAtual: Date;
  hoje: Date;
  itens: TarefaResumo[];
  eventos: EventoLocal[];
  concluidas: Map<string, TarefaResumo[]>;
  mostrarPrazos: boolean;
  marcado: Date | null;
  titulo: string;
  acoes: ReactNode;
  onAbrirDia: (d: Date) => void;
}) {
  const ano = diaAtual.getFullYear();
  const mes = diaAtual.getMonth();
  const offset = deslocamentoDoMes(new Date(ano, mes, 1));
  const totalDias = new Date(ano, mes + 1, 0).getDate();
  const linhas = Math.ceil((offset + totalDias) / 7);
  const hojeISO = dataLocalISO(hoje);
  const marcadoISO = marcado ? dataLocalISO(marcado) : null;

  const { porDia, resumo } = useMemo(() => {
    const porDia = new Map<string, ItemAgenda[]>();
    const por = (i: ItemAgenda) => { const l = porDia.get(i.dia); if (l) l.push(i); else porDia.set(i.dia, [i]); };
    for (const t of itens) for (const i of itensDaTarefa(t, { mostrarPrazos })) por(i);
    for (const e of eventos) por({ chave: `evento:${e.id}`, tipo: "evento", id: String(e.id), titulo: e.titulo, dia: e.inicio, inicioMin: e.minutos, duracaoMin: e.duracaoMin, classe: e.corHex ? "" : e.cor, corHex: e.corHex, concluida: false, transacao: false, legenda: e.legenda });
    for (const l of porDia.values()) l.sort((a, b) => (a.inicioMin ?? -1) - (b.inicioMin ?? -1) || a.titulo.localeCompare(b.titulo, "pt-BR"));
    const prefixo = `${ano}-${String(mes + 1).padStart(2, "0")}-`;
    let feitas = 0, atrasadas = 0, pendentes = 0, eventosMes = 0;
    for (const [dia, lista] of concluidas) if (dia.startsWith(prefixo)) feitas += lista.length;
    for (const [dia, lista] of porDia) {
      if (!dia.startsWith(prefixo)) continue;
      for (const i of lista) {
        if (i.tipo === "evento") eventosMes++;
        else if (i.concluida) continue;
        else if (i.classe.includes("error") || dia < hojeISO) atrasadas++;
        else pendentes++;
      }
    }
    return { porDia, resumo: { feitas, atrasadas, pendentes, eventosMes } };
  }, [itens, eventos, concluidas, mostrarPrazos, ano, mes, hojeISO]);

  const inicioSemana = primeiroDiaDaSemana();
  const iniciais = Array.from({ length: 7 }, (_, i) => SEMANA[(i + inicioSemana) % 7]);

  const cartoes: { rotulo: string; valor: number; classe: string; icone: ReactNode }[] = [
    { rotulo: "Concluídas", valor: resumo.feitas, classe: "bg-success/12 text-success", icone: <CheckCircle2 size={16} aria-hidden /> },
    { rotulo: "Atrasadas", valor: resumo.atrasadas, classe: "bg-error/12 text-error", icone: <AlertTriangle size={16} aria-hidden /> },
    { rotulo: "Pendentes", valor: resumo.pendentes, classe: "bg-cyan/12 text-cyan", icone: <Flag size={16} aria-hidden /> },
    { rotulo: "Eventos", valor: resumo.eventosMes, classe: "bg-violet/12 text-violet", icone: <CalendarClock size={16} aria-hidden /> },
  ];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden [overscroll-behavior-x:none]" style={{ touchAction: "pan-y" }} data-mes-celular>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overscroll-behavior:contain] pb-24 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" >
        <div className="flex flex-col items-start gap-2 pb-2">
          <h1 className="whitespace-nowrap font-display text-xl text-text-primary">{titulo}</h1>
          {acoes}
        </div>
        <div className="grid grid-cols-7 pb-1">{iniciais.map((s, i) => <div key={i} className="py-1 text-center text-xs font-medium text-text-muted">{s}</div>)}</div>
        <div className="grid grid-cols-7 gap-y-1">
          {Array.from({ length: linhas * 7 }, (_, indice) => {
            const n = indice - offset + 1;
            const data = new Date(ano, mes, n);
            const iso = dataLocalISO(data);
            const dentro = n >= 1 && n <= totalDias;
            const lista = porDia.get(iso) ?? [];
            const feitas = concluidas.get(iso)?.length ?? 0;
            const ativo = iso === marcadoISO;
            const ehHoje = iso === hojeISO;
            return (
              <button key={indice} type="button" data-dia-mes={iso} aria-label={`Ver tarefas de ${data.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}`} onClick={() => onAbrirDia(data)}
                className={`mx-auto flex h-11 w-11 flex-col items-center justify-center gap-1 rounded-2xl text-sm tabular-nums transition-colors ${ativo ? "bg-surface-3 ring-1 ring-steel-400/60" : "active:bg-surface-2"} ${dentro ? "text-text-primary" : "text-text-muted opacity-40"}`}>
                <span className={`flex h-6 w-6 items-center justify-center rounded-full ${ehHoje ? "bg-steel-500 font-semibold text-white" : ""}`}>{data.getDate()}</span>
                <span aria-hidden className="flex h-1.5 items-center gap-0.5">
                  {lista.slice(0, 3).map((i) => <i key={i.chave} style={i.tipo === "evento" && i.corHex ? { backgroundColor: i.corHex } : undefined} className={`h-1.5 w-1.5 rounded-full ${corDoItem(i)}`} />)}
                  {feitas > 0 && <i data-concluidas={feitas} className="h-1.5 w-1.5 rounded-full bg-success" />}
                </span>
              </button>
            );
          })}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          {cartoes.map((c) => (
            <div key={c.rotulo} className="flex flex-col gap-2 rounded-2xl bg-surface-1 p-4">
              <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${c.classe}`}>{c.icone}</span>
              <span className="font-display text-2xl leading-none text-text-primary">{c.valor}</span>
              <span className="text-xs text-text-muted">{c.rotulo}</span>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}
