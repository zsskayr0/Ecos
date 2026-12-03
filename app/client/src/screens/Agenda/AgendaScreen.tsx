import { SkeletonAgendaLista } from "@/components/common/SkeletonTelas";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type TouchEvent } from "react";
import { doCofre, type EventoLocal } from "@/lib/eventos-locais";
import { useEventosDoPeriodo } from "@/lib/eventos-agenda";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { AlertTriangle, ListChecks, Clock, CheckCircle2, ChevronLeft, ChevronRight, Maximize2, X, CalendarDays, CalendarRange, CalendarPlus, Cloud, Columns3, Flag, LayoutGrid, PanelTop, Plus, Repeat, Sun, Lock } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { Dialog } from "@/components/common/Dialog";
import { agenda as agendaApi, eventos as eventosApi, tarefas as tarefasApi, rotina as rotinaApi, financeiro, vault, ApiError, type BlocoPlanejado, type CategoriaEvento, type PrioridadeTarefa, type TarefaResumo } from "@/lib/api";
import { formatDuracao } from "@/lib/format";
import { EmptyState } from "@/components/common/EmptyState";
import { CalendarClock } from "lucide-react";
import { RESERVA_CELULA_COMPACTA_PX, calcularVisiveis, classeDiaMes } from "./mes-celula";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useIsDesktop } from "@/lib/use-viewport";
import { MenuSuspenso, TOM, type OpcaoMenu } from "@/components/common/MenuSuspenso";
import { diaEMinutosLocais, ENCAIXE_PADRAO, HORA_PADRAO_MIN, concluidasPorDia, horaLocal, OPCOES_ENCAIXE, aplicarPayloadNoBloco, dataLocalISO, duracaoParaAlocar, instanteLocalISO, itensDaTarefa, itemDoBloco, meioDiaLocal, payloadDoBloco, somarDiasISO, type ItemAgenda, type PayloadBloco, type Posicao } from "@/lib/agenda-tempo";
import { useOuvirArrasteTarefa, type TarefaArrastavel } from "@/lib/arraste-tarefa";
import { cabecalhoDaSemana, deslocamentoDoMes, primeiroDiaDaSemana } from "@/lib/formato-data";
import { usePreferenciasCalendario } from "@/lib/preferencias-calendario";
import { lerPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { DiaMaximizado } from "./DiaMaximizado";
import { CartaoTarefa } from "./CartaoTarefa";
import { AlocarTempoDialog } from "./AlocarTempoDialog";
import { useEdicaoOtimista } from "@/lib/agenda-otimista";
import { GradeTempo, type NovaTarefaRapida } from "./GradeTempo";
import { PlanejamentoQuinzenal } from "./PlanejamentoQuinzenal";
import { EventoDialog } from "../Eventos/EventoDialog";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";
import { useAppUI } from "@/lib/ui-context";

import { mensagemDeErro } from "@/lib/erros";
import { avisarComDesfazer } from "@/lib/desfazer";
import { iniciarArrasteMes, lerArrasteMes, temArrasteMes, type ItemArrastadoMes } from "@/lib/arraste-mes";
import { TimelineScreen } from "../Timeline/TimelineScreen";
import { BarraLateralAgenda } from "./BarraLateralAgenda";
import { MesCelular } from "./MesCelular";
import { TimelineDoDia } from "../Timeline/TimelineDoDia";
import { TIPOS_AGENDA, gravarFiltrosAgenda, lerFiltrosAgenda, tipoDoItem, type FiltrosAgenda, type TipoAgenda } from "@/lib/filtros-agenda";
import { Activity } from "lucide-react";
import { PopoverAncorado, quandoDoItem, type ResumoPopover } from "@/components/common/PopoverAncorado";
type ModoAgenda = "dia" | "tres_dias" | "semana" | "quinzenal" | "mes" | "seis_meses" | "anual";
type AncoraPopup = { left: number; top: number; width: number; height: number };

const CHAVE_CACHE_AGENDA = "ecos:agenda:visualizacao";
const CHAVE_ENCAIXE = "ecos:agenda:encaixe";

/** Dia LOCAL (`YYYY-MM-DD`). Nunca o dia em UTC: à noite no Brasil ele já é o dia seguinte e a tarefa cairia na coluna errada. */
function paraISO(d: Date) {
  return dataLocalISO(d);
}

function lerEncaixe(): number {
  try {
    const salvo = Number(localStorage.getItem(CHAVE_ENCAIXE));
    return (OPCOES_ENCAIXE as readonly number[]).includes(salvo) ? salvo : lerPreferenciasAplicativo().agendaEncaixe ?? ENCAIXE_PADRAO;
  } catch {
    return ENCAIXE_PADRAO;
  }
}

function itemDoEvento(e: EventoLocal): ItemAgenda {
  return { chave: `evento:${e.id}`, tipo: "evento", id: String(e.id), titulo: e.titulo, dia: e.inicio, inicioMin: e.minutos, duracaoMin: e.duracaoMin, classe: e.corHex ? "" : e.cor, corHex: e.corHex, concluida: false, transacao: doCofre(e), legenda: e.legenda };
}

/** A Agenda mostra tanto blocos com hora quanto tarefas que só possuem data/prazo. */
function dataDaTarefa(tarefa: TarefaResumo): string | null {
  return tarefa.scheduled_at ? paraISO(new Date(tarefa.scheduled_at)) : tarefa.due_date;
}

function somarDias(d: Date, n: number) {
  const novo = new Date(d);
  novo.setDate(novo.getDate() + n);
  return novo;
}

function gerarDiasDoMes(referencia: Date) {
  const ano = referencia.getFullYear();
  const mes = referencia.getMonth();
  const primeiroDia = new Date(ano, mes, 1);
  const totalDias = new Date(ano, mes + 1, 0).getDate();
  const offset = deslocamentoDoMes(primeiroDia);
  return { offset, totalDias, ano, mes };
}

/** Semana (domingo ou segunda, conforme a preferência) que contém `d`. */
function inicioDaSemana(d: Date) {
  return somarDias(d, -((d.getDay() - primeiroDiaDaSemana() + 7) % 7));
}

function limitesDoPeriodo(modo: ModoAgenda, referencia: Date): { de: string; ate: string } {
  if (modo === "mes") return { de: paraISO(new Date(referencia.getFullYear(), referencia.getMonth(), 1)), ate: paraISO(new Date(referencia.getFullYear(), referencia.getMonth() + 1, 0)) };
  if (modo === "seis_meses") return { de: paraISO(new Date(referencia.getFullYear(), referencia.getMonth(), 1)), ate: paraISO(new Date(referencia.getFullYear(), referencia.getMonth() + 6, 0)) };
  if (modo === "anual") return { de: paraISO(new Date(referencia.getFullYear(), 0, 1)), ate: paraISO(new Date(referencia.getFullYear(), 11, 31)) };
  const de = modo === "dia" || modo === "tres_dias" ? referencia : inicioDaSemana(referencia);
  const quantidade = modo === "dia" ? 1 : modo === "tres_dias" ? 3 : modo === "quinzenal" ? 14 : 7;
  return { de: paraISO(de), ate: paraISO(somarDias(de, quantidade - 1)) };
}

function lerEstadoInicialAgenda(): { modo: ModoAgenda; dia: Date } {
  try {
    const salvo = JSON.parse(localStorage.getItem(CHAVE_CACHE_AGENDA) ?? "{}") as { modo?: unknown; dia?: unknown };
    // Vindo da antiga /timeline (desktop): abre no mês, onde a Timeline fica ao lado.
    if (new URLSearchParams(window.location.search).get("modo") === "mes") salvo.modo = "mes";
    const modo: ModoAgenda = ["dia", "tres_dias", "semana", "quinzenal", "mes", "seis_meses", "anual"].includes(String(salvo.modo)) ? salvo.modo as ModoAgenda : "mes";
    // Meio-dia evita que a conversão UTC desloque o dia no fuso local.
    const dia = typeof salvo.dia === "string" ? new Date(`${salvo.dia}T12:00:00`) : new Date();
    return { modo, dia: Number.isNaN(dia.getTime()) ? new Date() : dia };
  } catch {
    return { modo: "mes", dia: new Date() };
  }
}

/** O que a Quinzenal muda numa tarefa: o prazo (mover entre dias) e/ou o status (checkbox do card). */
interface PayloadTarefa {
  due_date?: string | null;
  status?: "pendente" | "concluida";
}

function aplicarPayloadNaTarefa(t: TarefaResumo, p: PayloadTarefa): TarefaResumo {
  const novo = { ...t };
  if (p.due_date !== undefined) novo.due_date = p.due_date;
  if (p.status) { novo.status = p.status; novo.concluida_em = p.status === "concluida" ? new Date().toISOString() : null; }
  return novo;
}

interface Capacidade {
  disponivel_producao_min: number;
  consumido_tarefas_min: number;
  consumido_eventos_externos_min: number;
  disponivel_producao_total_min?: number;
  total_dia_min?: number;
  consumido_rotina_min?: number;
  tempo_livre_min?: number;
  estourado: boolean;
}

/**
 * Agenda — monthly/weekly/daily calendar + the day's time-block list
 * (section 3.4), reading real `GET /tarefas` and `GET /agenda/capacidade`.
 * User feedback: "a agenda continua intacta ali, com funções de calendário
 * mensal, semanal e diário" — the three views share one selected-day state
 * and the same task list below; only the picker widget above it changes.
 */
export function AgendaScreen() {
  const desktop = useIsDesktop();
  const agendaRef = useRef<HTMLDivElement>(null);
  const abrirDocumento = useAbrirDocumento();
  const { abrirCaptura } = useAppUI();
  const { versao, notificar } = useRefreshBus();
  const [estadoInicial] = useState(lerEstadoInicialAgenda);
  const [modo, setModo] = useState<ModoAgenda>(estadoInicial.modo);
  const [diaAtual, setDiaAtual] = useState(estadoInicial.dia);
  const [pedidoAgora, setPedidoAgora] = useState(0);
  const hoje = new Date();
  // Dia marcado no calendário do mês: o último que a pessoa tocou (ou hoje). Ao trocar de mês só vale se o mês novo tiver hoje; senão fica sem marca.
  const [diaMarcado, setDiaMarcado] = useState<Date | null>(() => estadoInicial.dia);
  // Clicar num dia só abre o popup dele (janela no desktop, folha no celular): o período que está na tela (diaAtual) não se move.
  const [diaPopup, setDiaPopup] = useState(estadoInicial.dia);
  const diaFoco = diaPopup;
  const dataStr = paraISO(diaFoco);
  const dataPeriodo = paraISO(diaAtual);
  // Ao trocar de mês/semana/etc. a visão desliza para o lado de onde o período veio; ao trocar de modo, ela "acomoda" (sem remontar: a grade mantém a rolagem).
  const areaRef = useRef<HTMLDivElement>(null);
  const toquePeriodo = useRef<{ id: number; x: number; y: number } | null>(null);
  const periodoDe = limitesDoPeriodo(modo, diaAtual).de;
  const periodoAnterior = useRef({ modo, de: periodoDe });
  useEffect(() => {
    const antes = periodoAnterior.current;
    periodoAnterior.current = { modo, de: periodoDe };
    if (antes.modo === modo && antes.de === periodoDe) return;
    const el = areaRef.current;
    if (!el || typeof el.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const sentido = antes.modo !== modo ? 0 : periodoDe > antes.de ? 1 : -1;
    const curva = "cubic-bezier(0.2, 0.7, 0.25, 1)";
    el.animate(
      sentido === 0 ? [{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "scale(1)" }] : [{ opacity: 0, transform: `translateX(${sentido * 40}px)` }, { opacity: 1, transform: "translateX(0)" }],
      { duration: 280, easing: curva },
    );
    // Cada dia (célula do mês, coluna da grade, mês da visão anual) entra em cascata, do lado de onde veio o período.
    const partes = [...el.querySelectorAll<HTMLElement>("[data-dia-mes], [data-cabecalho-dia], [data-mini-mes]")];
    const colunas = sentido < 0 ? partes.length : 0;
    partes.forEach((parte, i) => {
      const ordem = sentido < 0 ? colunas - 1 - i : i;
      parte.animate(
        [{ opacity: 0, transform: sentido === 0 ? "translateY(8px) scale(0.94)" : `translateX(${sentido * 14}px) scale(0.94)` }, { opacity: 1, transform: "none" }],
        { duration: 320, delay: Math.min(ordem * 14, 320), easing: curva, fill: "backwards" },
      );
    });
  }, [modo, periodoDe]);

  const [blocos, setBlocos] = useState<TarefaResumo[] | null>(null);
  const [itensDoPeriodo, setItensDoPeriodo] = useState<TarefaResumo[]>([]);
  const [concluidasDoPeriodo, setConcluidasDoPeriodo] = useState<TarefaResumo[]>([]);
  /** Só na Quinzenal: pendentes sem prazo nem bloco (o painel lateral) e a capacidade de produção por dia da semana (0 = domingo). */
  const [semDataLista, setSemDataLista] = useState<TarefaResumo[]>([]);
  const [capacidadesSemana, setCapacidadesSemana] = useState<ReadonlyMap<number, number>>(new Map());
  /** Tempo alocado a tarefas no calendário (blocos). Não confundir com `blocos`, a lista de tarefas do dia do popup. */
  const [blocosDeTempo, setBlocosDeTempo] = useState<BlocoPlanejado[]>([]);
  const [alocarAberto, setAlocarAberto] = useState(false);
  // Preferências de Configurações → Calendário: início do dia (rolagem inicial) e prazos. Reagem ao salvar, sem recarregar.
  const { inicioMin, mostrarPrazos } = usePreferenciasCalendario();
  const [capacidade, setCapacidade] = useState<Capacidade | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const navigate = useNavigate();
  const [semRotina, setSemRotina] = useState(false);
  const [tarefasAbertas, setTarefasAbertas] = useState(false);
  const [ancoraPopup, setAncoraPopup] = useState<AncoraPopup | null>(null);
  const [criadorEventoAberto, setCriadorEventoAberto] = useState(false);
  const [maximizadoAberto, setMaximizadoAberto] = useState(false);
  const espaco = useEspacoFiltro();
  // Eventos vêm do servidor (os mesmos da aba Eventos, inclusive os do Google), com séries expandidas por dia.
  const periodoDosEventos = limitesDoPeriodo(modo, diaAtual);
  const { eventos: eventosLocais, mover: moverEventoNoServidor } = useEventosDoPeriodo(periodoDosEventos.de, periodoDosEventos.ate, versao, espaco, true);
  /** Evento aberto para edição (id no servidor); `ocorrencia` = só aquela ocorrência de uma série. */
  const [eventoEmEdicao, setEventoEmEdicao] = useState<{ id: string; ocorrencia?: string } | null>(null);
  const [categoriasEvento, setCategoriasEvento] = useState<CategoriaEvento[]>([]);
  useEffect(() => { eventosApi.categorias.listar({ espaco }).then(setCategoriasEvento).catch(() => setCategoriasEvento([])); }, [versao, espaco]);
  // Desktop, mês: clicar num item da grade abre o popover dele (resumo + ações rápidas), sem sair da tela.
  const [popover, setPopover] = useState<{ ancora: DOMRect; origem: HTMLElement; resumo: ResumoPopover } | null>(null);
  const resumoDoItem = (item: ItemAgenda): ResumoPopover => {
    const quando = quandoDoItem(item.dia, item.inicioMin);
    if (item.tipo === "tarefa" || item.tipo === "prazo") return {
      tipo: item.tipo === "prazo" ? "Prazo de tarefa" : "Tarefa", titulo: item.titulo, quando, cor: item.corHex,
      acoes: [
        { rotulo: "Abrir", onClick: () => abrirDocumento(`/tarefa/${item.id}`) },
        ...(item.concluida ? [] : [{ rotulo: "Concluir", primaria: true, onClick: () => { void tarefasApi.atualizarStatus(item.id, "concluida").then(notificar).catch((e) => setAvisoMover(mensagemDeErro(e, "Não foi possível concluir a tarefa."))); } }]),
      ],
    };
    const evento = eventosLocais.find((ev) => String(ev.id) === item.id);
    if (evento?.transacaoId) return { tipo: "Lançamento do Cofre", titulo: evento.titulo, quando, detalhe: evento.legenda, cor: evento.corHex, acoes: [{ rotulo: "Abrir lançamento", primaria: true, onClick: () => abrirDocumento(`/cofre/transacao/${evento.transacaoId}`) }] };
    if (evento?.recorrenciaId) return { tipo: "Conta a vencer", titulo: evento.titulo, quando, detalhe: evento.legenda, cor: evento.corHex, acoes: [{ rotulo: "Ver recorrências", primaria: true, onClick: () => navigate("/cofre/recorrencias") }] };
    return {
      tipo: "Evento", titulo: item.titulo, quando: evento?.duracaoMin && item.inicioMin !== null ? `${quando}–${hhmm(item.inicioMin + evento.duracaoMin)}` : quando, detalhe: evento?.local, cor: item.corHex,
      acoes: evento?.servidorId ? [{ rotulo: "Editar", primaria: true, onClick: () => setEventoEmEdicao({ id: evento.servidorId!, ocorrencia: evento.ocorrencia }) }] : [],
    };
  };
  const abrirItemAgenda = (item: ItemAgenda, e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    if (desktop && modo === "mes" && e.currentTarget instanceof HTMLElement && item.tipo !== "bloco") {
      const origem = e.currentTarget;
      setPopover((atual) => (atual?.origem === origem ? null : { ancora: origem.getBoundingClientRect(), origem, resumo: resumoDoItem(item) }));
      return;
    }
    if (item.tipo === "tarefa" || item.tipo === "prazo") abrirDocumento(`/tarefa/${item.id}`, e.type === "click" ? (e as MouseEvent<HTMLElement>) : undefined);
    else if (item.tipo === "evento") {
      const evento = eventosLocais.find((ev) => String(ev.id) === item.id);
      if (evento?.transacaoId) { abrirDocumento(`/cofre/transacao/${evento.transacaoId}`); return; }
      if (evento?.recorrenciaId) { navigate("/cofre/recorrencias"); return; }
      setEventoEmEdicao(evento?.servidorId ? { id: evento.servidorId, ocorrencia: evento.ocorrencia } : null);
    }
  };
  useEffect(() => { rotinaApi.listar().then((b) => setSemRotina(b.length === 0)).catch(() => setSemRotina(false)); }, [versao]);

  // A escolha de Mês/Semana/Dia é uma preferência de trabalho, não uma
  // configuração temporária da tela. Mantemos também o dia de referência
  // para que, ao voltar à Agenda, a pessoa retome exatamente o contexto.
  useEffect(() => {
    try {
      localStorage.setItem(CHAVE_CACHE_AGENDA, JSON.stringify({ modo, dia: paraISO(diaAtual) }));
    } catch { /* cache indisponível */ }
  }, [modo, diaAtual]);

  // Abrir um dia não espera a rede: mostra na hora o que já está carregado (cache do dia ou o que a visão do período já trouxe)
  // e atualiza em segundo plano quando as respostas chegam. O cache é por dia e espaço; qualquer mudança de dados (versão) o invalida.
  const cacheDia = useRef(new Map<string, { blocos: TarefaResumo[]; capacidade: Capacidade }>());
  const periodoRef = useRef(itensDoPeriodo);
  periodoRef.current = itensDoPeriodo;
  const diaAnterior = useRef<string | null>(null);
  const versaoDoCache = useRef(versao);
  useEffect(() => {
    let vivo = true;
    setErro(null);
    if (versaoDoCache.current !== versao) { cacheDia.current.clear(); versaoDoCache.current = versao; }
    const chaveCache = `${espaco}|${dataStr}`;
    if (diaAnterior.current !== dataStr) {
      const guardado = cacheDia.current.get(chaveCache);
      if (guardado) { setBlocos(guardado.blocos); setCapacidade(guardado.capacidade); }
      else setBlocos(periodoRef.current.filter((t) => itensDaTarefa(t, { mostrarPrazos: true }).some((i) => i.dia === dataStr)));
      diaAnterior.current = dataStr;
    }
    // O servidor guarda horários em UTC: ele precisa do fuso para saber onde o dia começa e termina.
    const [a, m, d] = dataStr.split("-").map(Number);
    const tz = -new Date(a, m - 1, d, 12).getTimezoneOffset();
    Promise.all([
      tarefasApi.listar({ data_de: dataStr, data_ate: dataStr, tz, espaco, limit: 100 }),
      tarefasApi.capacidade(dataStr, tz),
    ])
      .then(([t, c]) => {
        if (!vivo) return;
        cacheDia.current.set(chaveCache, { blocos: t.items, capacidade: c });
        setBlocos(t.items);
        setCapacidade(c);
      })
      .catch((e) => {
        if (!vivo) return;
        setErro(mensagemDeErro(e, "Não foi possível carregar a Agenda."));
        setBlocos([]);
      });
    return () => {
      vivo = false;
    };
  }, [dataStr, versao, espaco]);

  useEffect(() => {
    let vivo = true;
    const { de, ate } = limitesDoPeriodo(modo, diaAtual);
    const [ano, mes, dia] = de.split("-").map(Number);
    const tz = -new Date(ano, mes - 1, dia, 12).getTimezoneOffset();
    // Nas visões de tempo busca 1 dia a mais de cada lado: o corte de dia do servidor usa o fuso de um único dia (horário de verão!) e a grade refiltra no fuso local.
    const comMargem = modo === "dia" || modo === "tres_dias" || modo === "semana" || modo === "quinzenal";
    tarefasApi.listar({ data_de: comMargem ? somarDiasISO(de, -1) : de, data_ate: comMargem ? somarDiasISO(ate, 1) : ate, tz, espaco, limit: 500 }).then((resultado) => { if (vivo) setItensDoPeriodo(resultado.items); }).catch(() => { if (vivo) setItensDoPeriodo([]); });
    return () => { vivo = false; };
  }, [modo, dataPeriodo, versao, espaco]);

  // Dias em que Tarefas foram concluídas (`concluida_em`): o dia fica marcado no calendário. Sempre com 1 dia de margem de cada lado — o servidor corta o dia num fuso só; o agrupamento final é pelo dia local.
  useEffect(() => {
    let vivo = true;
    const { de, ate } = limitesDoPeriodo(modo, diaAtual);
    const [ano, mes, dia] = de.split("-").map(Number);
    const tz = -new Date(ano, mes - 1, dia, 12).getTimezoneOffset();
    tarefasApi.listar({ concluida_de: somarDiasISO(de, -1), concluida_ate: somarDiasISO(ate, 1), status: "concluida", tz, espaco, limit: 500 }).then((resultado) => { if (vivo) setConcluidasDoPeriodo(resultado.items); }).catch(() => { if (vivo) setConcluidasDoPeriodo([]); });
    return () => { vivo = false; };
  }, [modo, dataPeriodo, versao, espaco]);
  const concluidasNoDia = concluidasPorDia(concluidasDoPeriodo);

  // Quinzenal: o painel lateral lista as pendentes que ainda não têm prazo nem bloco (a listagem por data não as traz).
  useEffect(() => {
    if (modo !== "quinzenal") return;
    let vivo = true;
    tarefasApi.listar({ status: "pendente", espaco, limit: 500 }).then((r) => { if (vivo) setSemDataLista(r.items.filter((t) => !t.due_date && !t.scheduled_at)); }).catch(() => { if (vivo) setSemDataLista([]); });
    return () => { vivo = false; };
  }, [modo, versao, espaco]);

  // Capacidade de produção só depende do dia da SEMANA (é a soma dos blocos da Rotina), então 7 consultas cobrem os 14 dias.
  // Sem Rotina, ou num servidor que ainda não envia o total, o mapa fica vazio e a carga aparece sem o "/ capacidade".
  const inicioQuinzena = limitesDoPeriodo("quinzenal", diaAtual).de;
  useEffect(() => {
    if (modo !== "quinzenal" || semRotina) { setCapacidadesSemana(new Map()); return; }
    let vivo = true;
    const [ano, mes, dia] = inicioQuinzena.split("-").map(Number);
    const tz = -new Date(ano, mes - 1, dia, 12).getTimezoneOffset();
    const amostra = Array.from({ length: 7 }, (_, i) => somarDiasISO(inicioQuinzena, i));
    Promise.allSettled(amostra.map((d) => tarefasApi.capacidade(d, tz))).then((resultados) => {
      if (!vivo) return;
      const mapa = new Map<number, number>();
      resultados.forEach((r, i) => { if (r.status === "fulfilled" && typeof r.value.disponivel_producao_total_min === "number") mapa.set(meioDiaLocal(amostra[i]).getDay(), r.value.disponivel_producao_total_min); });
      setCapacidadesSemana(mapa);
    });
    return () => { vivo = false; };
  }, [modo, inicioQuinzena, semRotina]);
  const diasDaQuinzena = useMemo(() => Array.from({ length: 14 }, (_, i) => somarDiasISO(inicioQuinzena, i)), [inicioQuinzena]);
  const tarefasDoPlano = useMemo(() => {
    const ids = new Set(itensDoPeriodo.map((t) => t.id));
    return [...itensDoPeriodo, ...semDataLista.filter((t) => !ids.has(t.id))];
  }, [itensDoPeriodo, semDataLista]);

  // Blocos de tempo do período (só as visões de horário os desenham). Mesma margem de 1 dia: o corte de dia do servidor usa o fuso de um único dia.
  useEffect(() => {
    const tempo = modo === "dia" || modo === "tres_dias" || modo === "semana" || modo === "quinzenal";
    if (!tempo) { setBlocosDeTempo([]); return; }
    let vivo = true;
    const { de, ate } = limitesDoPeriodo(modo, diaAtual);
    const [ano, mes, dia] = de.split("-").map(Number);
    const tz = -new Date(ano, mes - 1, dia, 12).getTimezoneOffset();
    agendaApi.blocos({ data_de: somarDiasISO(de, -1), data_ate: somarDiasISO(ate, 1), tz }).then((b) => { if (vivo) setBlocosDeTempo(b); }).catch(() => { if (vivo) setBlocosDeTempo([]); });
    return () => { vivo = false; };
  }, [modo, dataPeriodo, versao]);

  const [encaixe, setEncaixe] = useState(lerEncaixe);
  useEffect(() => {
    try { localStorage.setItem(CHAVE_ENCAIXE, String(encaixe)); } catch { /* preferência não salva */ }
  }, [encaixe]);
  const [avisoMover, setAvisoMover] = useState<string | null>(null);
  useEffect(() => {
    if (!avisoMover) return;
    const t = window.setTimeout(() => setAvisoMover(null), 7000);
    return () => window.clearTimeout(t);
  }, [avisoMover]);

  // A Agenda NUNCA muda a data de uma tarefa: arrastar aloca TEMPO (um bloco) e mover/redimensionar mexe só no bloco.
  // A grade muda na hora, o `PATCH .../time-entries/:id` vai depois e, se falhar, tudo volta e a pessoa é avisada.
  const blocosRef = useRef(blocosDeTempo);
  blocosRef.current = blocosDeTempo;
  const { editar: editarBloco } = useEdicaoOtimista<BlocoPlanejado, PayloadBloco>({
    itens: blocosDeTempo,
    setItens: setBlocosDeTempo,
    salvar: (id, payload) => {
      const bloco = blocosRef.current.find((b) => b.id === id);
      return bloco ? tarefasApi.timeEntries.atualizar(bloco.tarefa_id, id, payload) : Promise.reject(new Error("bloco não encontrado"));
    },
    aplicar: aplicarPayloadNoBloco,
    aoConfirmar: notificar,
    aoFalhar: (e) => setAvisoMover(e instanceof ApiError ? `${e.message} A mudança foi desfeita.` : "Não foi possível salvar a mudança. Ela foi desfeita."),
    atrasoMs: 350,
  });

  // Quinzenal: mover uma tarefa para um dia define o PRAZO (`due_date`) — nunca o bloco de tempo. Mesma regra otimista dos blocos:
  // muda na hora, o PATCH vai depois e, se falhar, a tarefa volta ao último estado confirmado e a pessoa é avisada.
  const tarefasDoPlanoRef = useRef(tarefasDoPlano);
  tarefasDoPlanoRef.current = tarefasDoPlano;
  const { editar: editarTarefa } = useEdicaoOtimista<TarefaResumo, PayloadTarefa>({
    itens: tarefasDoPlano,
    setItens: (atualizar) => {
      const novas = atualizar(tarefasDoPlanoRef.current);
      tarefasDoPlanoRef.current = novas;
      // Quem ganha prazo sai do painel para o calendário (e vice-versa): as duas listas se separam pela presença de data.
      setItensDoPeriodo(novas.filter((t) => t.due_date || t.scheduled_at));
      setSemDataLista(novas.filter((t) => !t.due_date && !t.scheduled_at));
    },
    salvar: async (id, payload) => {
      if (payload.due_date !== undefined) await tarefasApi.atualizar(id, { due_date: payload.due_date });
      if (payload.status) await tarefasApi.atualizarStatus(id, payload.status);
    },
    aplicar: aplicarPayloadNaTarefa,
    aoConfirmar: notificar,
    aoFalhar: (e) => setAvisoMover(e instanceof ApiError ? `${e.message} A mudança foi desfeita.` : "Não foi possível salvar a mudança. Ela foi desfeita."),
    atrasoMs: 350,
  });

  function moverItem(item: ItemAgenda, destino: Posicao, origem: "ponteiro" | "teclado" | "menu") {
    if (item.tipo === "evento") {
      const evento = eventosLocais.find((e) => String(e.id) === item.id);
      if (!evento?.servidorId) return;
      if (!evento.movivel) { setAvisoMover("Evento de vários dias: para mudar o horário, clique nele e edite."); return; }
      // Ocorrência de série: muda só ela (o servidor grava uma exceção; a série continua no Google).
      moverEventoNoServidor(evento.servidorId, destino, evento.ocorrencia)
        .then(() => notificar())
        .catch((e) => setAvisoMover(e instanceof ApiError ? `${e.message} A mudança foi desfeita.` : "Não foi possível mover o evento. A mudança foi desfeita."));
      return;
    }
    if (item.tipo === "prazo") {
      // Prazo solto num horário vira bloco de tempo; o prazo continua onde estava. Solto fora de um horário, nada acontece.
      if (destino.inicioMin === null) return;
      const tarefa = itensDoPeriodo.find((t) => t.id === item.id);
      void alocarTarefa({ id: item.id, titulo: item.titulo, duracaoMin: tarefa?.duration_min ?? null, prioridade: tarefa?.prioridade }, { ...destino, duracaoMin: duracaoParaAlocar(tarefa?.duration_min) });
      return;
    }
    if (item.tipo !== "bloco") return; // tarefa com data própria: a Agenda não a move
    // Teclas em sequência juntam-se num único salvamento; gesto de ponteiro e menu salvam na hora.
    editarBloco(item.id, payloadDoBloco({ dia: item.dia, inicioMin: item.inicioMin, duracaoMin: item.duracaoMin }, destino), { imediato: origem !== "teclado" });
  }

  /**
   * Desktop, mês: um item arrastado (da grade ou da Timeline) caiu num dia. Tarefa mantém a hora (ou o prazo muda de
   * dia), evento muda de dia com o mesmo horário, lançamento do Cofre é reagendado e conta a vencer vira lançamento
   * pendente na data nova. Tudo com "Desfazer".
   */
  async function moverParaDia(arrastado: ItemArrastadoMes, dia: string) {
    const { chave } = arrastado;
    const rotulo = new Date(`${dia}T12:00:00`).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }).replace(/\./g, "");
    const feito = (desfazer: () => Promise<unknown>) => { notificar(); avisarComDesfazer(`Movido para ${rotulo}.`, desfazer, { aoDesfazer: notificar, sucesso: "Voltou para o dia de antes." }); };
    const falhou = (e: unknown, texto: string) => setAvisoMover(mensagemDeErro(e, texto));
    const [tipo, ...resto] = chave.split(":");
    try {
      if (tipo === "tarefa" || tipo === "prazo") {
        const id = resto.join(":");
        const tarefa = itensDoPeriodo.find((t) => t.id === id);
        const agendada = tipo === "tarefa" ? (tarefa?.scheduled_at ?? arrastado.scheduledAt ?? null) : null;
        if (agendada) {
          if (diaEMinutosLocais(agendada).dia === dia) return;
          await tarefasApi.atualizar(id, { scheduled_at: instanteLocalISO(dia, diaEMinutosLocais(agendada).minutos) });
          feito(() => tarefasApi.atualizar(id, { scheduled_at: agendada }));
          return;
        }
        const prazo = tarefa?.due_date ?? arrastado.dueDate ?? null;
        if (prazo?.slice(0, 10) === dia) return;
        await tarefasApi.atualizar(id, { due_date: dia });
        feito(() => tarefasApi.atualizar(id, { due_date: prazo }));
        return;
      }
      const evento = eventosLocais.find((e) => (tipo === "evento" ? `evento:${e.id}` : String(e.id)) === chave || (e.transacaoId && `transacao:${e.transacaoId}` === chave));
      if (!evento || evento.inicio === dia) return;
      if (evento.transacaoId) {
        const id = evento.transacaoId;
        await financeiro.reagendar(id, dia);
        feito(() => financeiro.reagendar(id, evento.inicio));
        return;
      }
      if (evento.recorrenciaId) {
        const rid = evento.recorrenciaId;
        const { transacao_id } = await financeiro.concluir(rid, evento.inicio, dia, { confirmar: false });
        feito(() => vault.transacoes.excluir(transacao_id));
        return;
      }
      if (!evento.servidorId) return;
      if (!evento.movivel) { setAvisoMover("Evento de vários dias: para mudar a data, clique nele e edite."); return; }
      const servidorId = evento.servidorId;
      const original: Posicao = { dia: evento.inicio, inicioMin: evento.minutos, duracaoMin: evento.duracaoMin };
      await moverEventoNoServidor(servidorId, { ...original, dia }, evento.ocorrencia);
      feito(() => moverEventoNoServidor(servidorId, original, evento.ocorrencia));
    } catch (e) {
      falhou(e, "Não foi possível mover o item. Nada mudou.");
      notificar();
    }
  }

  /** Uma tarefa foi solta no calendário (arrasto ou diálogo): reserva `destino.duracaoMin` de tempo. A tarefa em si não muda. */
  async function alocarTarefa(tarefa: TarefaArrastavel, destino: Posicao) {
    if (destino.inicioMin === null) return;
    const inicio = instanteLocalISO(destino.dia, destino.inicioMin);
    const provisorio: BlocoPlanejado = {
      id: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, tarefa_id: tarefa.id, tipo: "planejado", inicio_em: inicio, duracao_min: destino.duracaoMin, foco: "",
      titulo: tarefa.titulo, status: "pendente", prioridade: (tarefa.prioridade as PrioridadeTarefa | undefined) ?? "baixa", tarefa_duration_min: tarefa.duracaoMin,
    };
    setBlocosDeTempo((atuais) => [...atuais, provisorio]);
    try {
      await tarefasApi.timeEntries.criar(tarefa.id, { tipo: "planejado", inicio_em: inicio, duracao_min: destino.duracaoMin });
      notificar();
    } catch (e) {
      setBlocosDeTempo((atuais) => atuais.filter((b) => b.id !== provisorio.id));
      setAvisoMover(e instanceof ApiError ? `${e.message} O tempo não foi alocado.` : "Não foi possível alocar o tempo. Nada foi alterado.");
    }
  }

  /** Criação rápida pela grade: cria a Tarefa na Caixa de Entrada e já aloca o tempo selecionado. */
  async function criarTarefaNoHorario(dados: NovaTarefaRapida) {
    const { id } = await tarefasApi.criar({ titulo: dados.titulo, corpo: dados.corpo || undefined, prioridade: dados.prioridade, duration_min: dados.destino.duracaoMin });
    await alocarTarefa({ id, titulo: dados.titulo, duracaoMin: dados.destino.duracaoMin, prioridade: dados.prioridade }, dados.destino);
    return id;
  }

  /** Solta no mês: sem horário para escolher, o tempo cai às 09:00 daquele dia (dá para arrastar o bloco depois). */
  function alocarNoDia(tarefa: TarefaArrastavel, dia: string) {
    void alocarTarefa(tarefa, { dia, inicioMin: HORA_PADRAO_MIN, duracaoMin: duracaoParaAlocar(tarefa.duracaoMin) });
  }

  async function removerBloco(item: ItemAgenda) {
    const bloco = blocosRef.current.find((b) => b.id === item.id);
    if (!bloco) return;
    setBlocosDeTempo((atuais) => atuais.filter((b) => b.id !== bloco.id));
    try {
      await tarefasApi.timeEntries.excluir(bloco.tarefa_id, bloco.id);
      notificar();
    } catch (e) {
      setBlocosDeTempo((atuais) => (atuais.some((b) => b.id === bloco.id) ? atuais : [...atuais, bloco]));
      setAvisoMover(e instanceof ApiError ? `${e.message} O bloco voltou.` : "Não foi possível remover o bloco. Ele voltou.");
    }
  }

  const ehHojeFn = (d: Date) => paraISO(d) === paraISO(hoje);
  const pendentes = blocos?.filter((b) => b.status === "pendente").length ?? 0;
  // Desktop, mês: a Timeline fica ao lado e acompanha o dia marcado (o popup do dia continua, pela grade de horários).
  const mesComTimeline = desktop && modo === "mes";
  // Visão híbrida (barra lateral + Timeline + grade) também nas visões de horário.
  const tempoHibrido = desktop && (modo === "semana" || modo === "tres_dias" || modo === "dia");
  const hibrida = mesComTimeline || tempoHibrido;
  // Desktop, mês: os dias são quadrados em qualquer resolução. A altura disponível decide o lado do dia; a grade fica
  // com 7 lados de largura e a Timeline fica com o resto (mas nunca menos que 17rem).
  const areaDividida = useRef<HTMLDivElement>(null);
  const colunaMes = useRef<HTMLDivElement>(null);
  const [tamanhoMes, setTamanhoMes] = useState<{ largura: number; altura: number; timeline: number; lateral: boolean } | null>(null);
  const linhasDoMes = (() => { const { offset, totalDias } = gerarDiasDoMes(diaAtual); return Math.ceil((offset + totalDias) / 7); })();
  useLayoutEffect(() => {
    const area = areaDividida.current;
    const coluna = colunaMes.current;
    if (!hibrida || !area || (mesComTimeline && !coluna) || typeof ResizeObserver === "undefined") { setTamanhoMes(null); return; }
    const medir = () => {
      // Visões de horário: só decide se a barra lateral cabe; a grade de horas fica com o resto.
      if (!mesComTimeline || !coluna) {
        const lateral = area.clientWidth >= 1440;
        setTamanhoMes((t) => (t && t.largura === 0 && t.lateral === lateral ? t : { largura: 0, altura: 0, timeline: 0, lateral }));
        return;
      }
      // A altura vem da linha da grade (o pai), não da própria coluna: ela pode ter ficado mais baixa na medida anterior.
      const altura = area.clientHeight - (area.querySelector<HTMLElement>(":scope > header")?.offsetHeight ?? 0);
      const semana = coluna.querySelector<HTMLElement>("[data-cabecalho-semana]")?.offsetHeight ?? 37;
      const bordas = 2;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize || "16");
      // 20rem: com 17rem "Hoje, 2 de dezembro" e "Amanhã, qui, 3 de dez" quebravam em 2–3 linhas.
      const [minTimeline, maxTimeline, vao] = [20 * rem, 30 * rem, 16];
      // A barra lateral (mini calendário + calendários) só entra quando a tela tem folga para ela.
      const lateral = area.clientWidth >= 1440 ? 16 * rem + 2 * vao : 0;
      const livre = area.clientWidth - lateral;
      // Dia quadrado até onde der; em tela larga ele pode alargar até 1,4× a altura (como num calendário comum) e,
      // se ainda sobrar espaço, o conjunto fica centralizado em vez de esticar a Timeline em linhas enormes.
      const alturaDia = (altura - semana - bordas) / linhasDoMes;
      const larguraDia = Math.max(40, Math.floor(Math.min(alturaDia * 1.4, (livre - minTimeline - vao - bordas) / 7)));
      // A grade ocupa a altura toda (o dia pode ficar mais alto que largo): com o dia preso ao quadrado, sobrava faixa
      // vazia embaixo e os eventos eram cortados em células baixas.
      const ladoAlto = Math.max(40, Math.floor(alturaDia));
      const largura = larguraDia * 7 + bordas;
      const alturaMes = ladoAlto * linhasDoMes + semana + bordas;
      const timeline = Math.floor(Math.max(minTimeline, Math.min(maxTimeline, livre - largura - vao)));
      const comLateral = lateral > 0;
      setTamanhoMes((t) => (t && t.largura === largura && t.altura === alturaMes && t.timeline === timeline && t.lateral === comLateral ? t : { largura, altura: alturaMes, timeline, lateral: comLateral }));
    };
    medir();
    const obs = new ResizeObserver(medir);
    obs.observe(area);
    if (coluna) obs.observe(coluna);
    return () => obs.disconnect();
  }, [mesComTimeline, hibrida, linhasDoMes]);
  // "Meus calendários": o que aparece na grade e na Timeline (a atividade é um deles).
  const [filtros, setFiltros] = useState<FiltrosAgenda>(lerFiltrosAgenda);
  const alternarFiltro = (tipo: TipoAgenda) => setFiltros((f) => { const novo = { ...f, [tipo]: !f[tipo] }; gravarFiltrosAgenda(novo); return novo; });
  const mostrarAtividade = filtros.atividade;
  const alternarAtividade = () => alternarFiltro("atividade");
  const diaEmFocoTimeline = paraISO(diaMarcado ?? diaAtual);
  const modoRef = useRef(modo);
  modoRef.current = modo;
  const focarDiaDaTimeline = useCallback((iso: string) => {
    const [a, m, d] = iso.split("-").map(Number);
    const data = new Date(a, m - 1, d);
    setDiaMarcado(data);
    setDiaPopup(data);
    setDiaAtual((atual) => {
      if (modoRef.current === "mes") return atual.getFullYear() === a && atual.getMonth() === m - 1 ? atual : data;
      const { de, ate } = limitesDoPeriodo(modoRef.current, atual);
      return iso >= de && iso <= ate ? atual : data;
    });
  }, []);
  const [versaoPedidoDia, setVersaoPedidoDia] = useState(0);
  /** Pontinhos do mini calendário: as cores dos tipos que cada dia carregado tem (respeitando os filtros). */
  // O mini calendário tem carga própria do mês que mostra: assim os pontinhos existem no mês inteiro, também na
  // semana/dia (que só carregam o período da grade) e quando a pessoa navega o mini calendário pelas setas.
  const [mesMini, setMesMini] = useState(() => paraISO(new Date(diaAtual.getFullYear(), diaAtual.getMonth(), 1)));
  const fimMesMini = (() => { const [a, m] = mesMini.split("-").map(Number); return paraISO(new Date(a, m, 0)); })();
  const [tarefasMini, setTarefasMini] = useState<TarefaResumo[]>([]);
  useEffect(() => {
    if (!hibrida) return;
    let vivo = true;
    const tz = -new Date(`${mesMini}T12:00:00`).getTimezoneOffset();
    tarefasApi.listar({ data_de: mesMini, data_ate: fimMesMini, tz, espaco, limit: 500 })
      .then((r) => { if (vivo) setTarefasMini(r.items); }).catch(() => { if (vivo) setTarefasMini([]); });
    return () => { vivo = false; };
  }, [hibrida, mesMini, fimMesMini, espaco, versao]);
  const { eventos: eventosMini } = useEventosDoPeriodo(mesMini, fimMesMini, versao, espaco, hibrida);
  const marcasDoMes = useMemo(() => {
    const cor = new Map(TIPOS_AGENDA.map((t) => [t.tipo, t.cor]));
    const marcas = new Map<string, string[]>();
    const marcar = (dia: string, tipo: TipoAgenda) => {
      if (!filtros[tipo]) return;
      const c = cor.get(tipo)!;
      const l = marcas.get(dia);
      if (!l) marcas.set(dia, [c]); else if (!l.includes(c)) l.push(c);
    };
    for (const t of tarefasMini) for (const i of itensDaTarefa(t, { mostrarPrazos })) if (!i.concluida) marcar(i.dia, tipoDoItem(i));
    for (const e of eventosMini) marcar(e.inicio, tipoDoItem({ ...e, tipo: "evento" }));
    return marcas;
  }, [tarefasMini, eventosMini, mostrarPrazos, filtros]);
  const selecionarDia = (data: Date, alvo?: HTMLElement) => {
    setVersaoPedidoDia((n) => n + 1);
    setDiaPopup(data);
    setDiaMarcado(data);
    // Desktop, mês: o dia não abre popup; a Timeline ao lado rola até ele e o põe em foco.
    if (hibrida) { setTarefasAbertas(false); return; }
    const pai = agendaRef.current?.getBoundingClientRect();
    const retangulo = alvo?.getBoundingClientRect();
    if (desktop && pai && retangulo) setAncoraPopup({ left: retangulo.left - pai.left, top: retangulo.top - pai.top, width: retangulo.width, height: retangulo.height });
    else setAncoraPopup(null);
    setTarefasAbertas(true);
  };
  // "Hoje" é igual em todas as visões: se o período visível já contém hoje, abre o popup do dia; senão navega até o período
  // certo e (nas visões de tempo) rola a grade até o horário atual.
  const irParaHoje = (alvo: HTMLElement) => {
    const { de, ate } = limitesDoPeriodo(modo, diaAtual);
    const hojeISO = paraISO(hoje);
    if (hojeISO >= de && hojeISO <= ate) selecionarDia(hoje, alvo);
    else { setDiaAtual(hoje); setDiaMarcado(hoje); setDiaPopup(hoje); setTarefasAbertas(false); setPedidoAgora((n) => n + 1); }
  };
  const navegarPeriodo = (direcao: number) => {
    if (modo === "mes") {
      // No mês seguinte/anterior: se ele contém hoje, o período volta a hoje; senão abre no dia 1, sem nenhum dia marcado.
      const alvo = new Date(diaAtual.getFullYear(), diaAtual.getMonth() + direcao, 1);
      const agora = new Date();
      const temHoje = alvo.getFullYear() === agora.getFullYear() && alvo.getMonth() === agora.getMonth();
      setDiaAtual(temHoje ? agora : alvo);
      setDiaMarcado(temHoje ? agora : null);
      if (temHoje) setDiaPopup(agora);
      return;
    }
    setDiaAtual((atual) => navegarOutroPeriodo(atual, direcao));
  };
  const navegarOutroPeriodo = (atual: Date, direcao: number) => {
    if (modo === "mes") return new Date(atual.getFullYear(), atual.getMonth() + direcao, 1);
    if (modo === "seis_meses") return new Date(atual.getFullYear(), atual.getMonth() + direcao * 6, 1);
    if (modo === "anual") return new Date(atual.getFullYear() + direcao, atual.getMonth(), 1);
    return somarDias(atual, direcao * (modo === "tres_dias" ? 3 : modo === "quinzenal" ? 14 : modo === "semana" ? 7 : 1));
  };

  function iniciarGestoPeriodo(e: TouchEvent<HTMLDivElement>) {
    toquePeriodo.current = null;
    const alvo = e.target;
    if (desktop || e.touches.length !== 1 || !(alvo instanceof Element) || !e.currentTarget.contains(alvo)) return;
    if (alvo.closest("[data-item], [data-resize], [role=menu], [role=listbox], input, select, textarea, [contenteditable]")) return;
    // A grade semanal pode ter colunas fora da tela. Nesse trecho, o gesto continua rolando a grade.
    for (let el: Element | null = alvo; el && el !== e.currentTarget; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) return;
    }
    const toque = e.touches[0];
    toquePeriodo.current = { id: toque.identifier, x: toque.clientX, y: toque.clientY };
  }

  function acompanharGestoPeriodo(e: TouchEvent<HTMLDivElement>) {
    const inicio = toquePeriodo.current;
    if (!inicio) return;
    const toque = e.touches[0];
    if (e.touches.length !== 1 || toque.identifier !== inicio.id) {
      toquePeriodo.current = null;
      return;
    }
    const dx = Math.abs(toque.clientX - inicio.x);
    const dy = Math.abs(toque.clientY - inicio.y);
    if (dy > 12 && dy > dx) toquePeriodo.current = null;
  }

  function concluirGestoPeriodo(e: TouchEvent<HTMLDivElement>) {
    const inicio = toquePeriodo.current;
    toquePeriodo.current = null;
    const toque = e.changedTouches[0];
    if (!inicio || !toque || toque.identifier !== inicio.id || e.touches.length !== 0) return;
    const dx = toque.clientX - inicio.x;
    const dy = toque.clientY - inicio.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
    e.preventDefault();
    navegarPeriodo(dx < 0 ? 1 : -1);
  }

  // Mês recolhido (celular): o resumo do dia vai embutido embaixo do calendário, em vez de abrir a folha.
  /** A grade de horários de um dia: a mesma no popup, no resumo do celular e no dia expandido da Timeline. */
  const gradeDoDia = (iso: string) => <GradeTempo concluidas={concluidasNoDia} dias={[iso]} hoje={paraISO(hoje)} itens={[...itensDoPeriodo.flatMap((t) => itensDaTarefa(t, { mostrarPrazos })), ...blocosDeTempo.map(itemDoBloco), ...eventosLocais.map(itemDoEvento)].filter((i) => i.dia === iso)} inicioMin={inicioMin} encaixe={encaixe} onMudarEncaixe={setEncaixe} onSelecionarDia={() => {}} onAbrirItem={abrirItemAgenda} onMover={moverItem} onRemover={removerBloco} onAlocarTarefa={alocarTarefa} onCriarNoHorario={criarTarefaNoHorario} onAbrirTarefaCriada={(id) => abrirDocumento(`/tarefa/${id}`)} onAbrirCriacaoCompleta={() => abrirCaptura("tarefa")} />;
  const renderResumoDoDia = (dia: Date) => <ResumoEmbutido key={paraISO(dia)} eventosDoDia={eventosLocais.filter((ev) => ev.inicio === paraISO(dia))} onAbrirEvento={(ev, manterAberto) => { if (!manterAberto) setTarefasAbertas(false); if (ev.transacaoId) { abrirDocumento(`/cofre/transacao/${ev.transacaoId}`); return; } if (ev.recorrenciaId) { navigate("/cofre/recorrencias"); return; } if (!desktop && ev.servidorId) { navigate(`/eventos?evento=${encodeURIComponent(ev.servidorId)}${ev.ocorrencia ? `&ocorrencia=${encodeURIComponent(ev.ocorrencia)}` : ""}`); return; } setEventoEmEdicao(ev.servidorId ? { id: ev.servidorId, ocorrencia: ev.ocorrencia } : null); }} dia={dia} blocos={blocos} concluidasDoDia={concluidasNoDia.get(paraISO(dia)) ?? []} capacidade={capacidade} semRotina={semRotina} erro={erro} pendentes={pendentes} onAjustarRotina={() => navigate("/perfil/rotina")} abrirDocumento={abrirDocumento} visaoDia={gradeDoDia(paraISO(dia))} />;

  return (
    <div ref={agendaRef} className={`relative flex min-h-0 flex-col ${desktop ? "h-full px-4 pt-1 pb-4" : "h-[calc(100dvh-13rem-var(--ecos-safe-top)-var(--ecos-safe-bottom))] min-h-[30rem] px-3 pt-1"}`}>
      <div ref={areaRef} style={!desktop && modo === "mes" ? { touchAction: "pan-y pinch-zoom", overscrollBehaviorX: "none" } : undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden" onTouchStart={iniciarGestoPeriodo} onTouchMove={acompanharGestoPeriodo} onTouchEnd={concluirGestoPeriodo} onTouchCancel={() => { toquePeriodo.current = null; }}>
      {(modo === "mes" || tempoHibrido) && (
        <div ref={areaDividida} style={hibrida && tamanhoMes ? { gridTemplateColumns: mesComTimeline ? `${tamanhoMes.timeline}px ${tamanhoMes.largura}px${tamanhoMes.lateral ? " 16rem" : ""}` : `minmax(17rem,24rem) minmax(0,1fr)${tamanhoMes.lateral ? " 16rem" : ""}` } : undefined} className={hibrida ? "grid min-h-0 flex-1 grid-cols-[minmax(17rem,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] justify-center gap-x-4" : "contents"}>
        {/* Uma barra só para as duas colunas: o mês, a navegação e o que mostrar valem para a Timeline e para a grade. */}
        {hibrida && <header style={{ gridColumn: "1 / -1" }} className="flex flex-wrap items-center justify-between gap-3 pb-3 pt-1">
          <div className="flex items-baseline gap-3"><h1 className="font-display text-2xl text-text-primary">{mesComTimeline ? nomeDoMes(diaAtual) : rotuloDoPeriodoTempo(modo, diaAtual)}</h1><span className="text-xs font-medium uppercase tracking-[0.12em] text-text-muted">Agenda</span></div>
          <div className="flex flex-wrap items-center gap-2">
            {!tamanhoMes?.lateral && <button type="button" onClick={alternarAtividade} aria-pressed={mostrarAtividade} title={mostrarAtividade ? "Ocultar o registro de atividade" : "Mostrar o registro de atividade"}
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors ${mostrarAtividade ? "border-cyan/40 bg-cyan/10 text-cyan" : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"}`}>
              <Activity size={15} aria-hidden />Atividade
            </button>}
            <AcoesAgenda modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} onAlocar={() => setAlocarAberto(true)} />
          </div>
        </header>}
        {modo === "mes" && <div ref={colunaMes} style={mesComTimeline && tamanhoMes ? { width: tamanhoMes.largura, height: tamanhoMes.altura, gridColumn: 2, gridRow: 2 } : undefined} className={mesComTimeline ? "col-start-2 row-start-2 flex min-h-0 min-w-0 flex-col self-start" : "contents"}>
        {!desktop ? <MesCelular titulo={nomeDoMes(diaAtual)} acoes={<AcoesAgenda semSetas modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} onAlocar={() => setAlocarAberto(true)} />} diaAtual={diaAtual} hoje={hoje} itens={itensDoPeriodo} eventos={eventosLocais} concluidas={concluidasNoDia} mostrarPrazos={mostrarPrazos} marcado={tarefasAbertas ? diaFoco : null} onAbrirDia={(d) => selecionarDia(d)} /> : <VisaoMes filtros={mesComTimeline ? filtros : undefined} semCabecalho={mesComTimeline} onMoverParaDia={mesComTimeline ? (a, dia) => { void moverParaDia(a, dia); } : undefined} onAbrirItem={abrirItemAgenda} modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} diaAtual={diaAtual} hoje={hoje} itens={itensDoPeriodo} eventos={eventosLocais} concluidas={concluidasNoDia} onSelecionar={selecionarDia} marcado={diaMarcado} aoMarcar={(d) => { setDiaPopup(d); setDiaMarcado(d); }} aoHojeRecolhido={() => { setDiaAtual(hoje); setDiaPopup(hoje); setDiaMarcado(hoje); }} renderDia={renderResumoDoDia} onAlocarTarefa={alocarNoDia} mostrarPrazos={mostrarPrazos} onAlocar={() => setAlocarAberto(true)} />}
        </div>}
        {tempoHibrido && <div style={{ gridColumn: 2, gridRow: 2 }} className="flex min-h-0 min-w-0 flex-col">
          <VisaoTempo semCabecalho concluidas={concluidasNoDia} pedidoAgora={pedidoAgora} modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} diaAtual={diaAtual} hoje={hoje} onSelecionar={selecionarDia} eventos={eventosLocais} tarefas={itensDoPeriodo} blocos={blocosDeTempo} inicioMin={inicioMin} mostrarPrazos={mostrarPrazos} onRemoverItem={removerBloco} onAlocarTarefa={alocarTarefa} onCriarNoHorario={criarTarefaNoHorario} onAbrirTarefaCriada={(id) => abrirDocumento(`/tarefa/${id}`)} onAbrirCriacaoCompleta={() => abrirCaptura("tarefa")} onAlocar={() => setAlocarAberto(true)} encaixe={encaixe} onMudarEncaixe={setEncaixe} onMoverItem={moverItem} onAbrirItem={abrirItemAgenda} />
        </div>}
        {/* A Timeline fica à esquerda (ordem visual; no DOM continua depois da grade). */}
        {/* Barra lateral à direita da grade, com respiro: mini calendário e "Meus calendários". */}
        {hibrida && tamanhoMes?.lateral && <div style={{ gridColumn: 3, gridRow: 2 }} className="ml-2 flex min-h-0 min-w-0 flex-col border-l border-border/60 pl-5">
          <BarraLateralAgenda mesInicial={diaAtual} onMudarMes={(m) => setMesMini(paraISO(m))} periodo={tempoHibrido ? limitesDoPeriodo(modo, diaAtual) : undefined} hoje={paraISO(hoje)} diaFoco={diaEmFocoTimeline} marcas={marcasDoMes} onSelecionar={(d) => { if (d.getMonth() !== diaAtual.getMonth() || d.getFullYear() !== diaAtual.getFullYear()) setDiaAtual(d); selecionarDia(d); }} filtros={filtros} onAlternar={alternarFiltro} />
        </div>}
        {hibrida && <div style={{ gridColumn: 1, gridRow: 2 }} className="col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col border-r border-border/60 [&>section]:min-h-0 [&>section]:flex-1"><TimelineScreen embutida={{ diaEmFoco: diaEmFocoTimeline, onDiaEmFoco: focarDiaDaTimeline, mostrarAtividade, filtros, versaoPedido: versaoPedidoDia, onNovoNoDia: (dia) => abrirCaptura("tarefa", dia), horarios: mesComTimeline ? { ...limitesDoPeriodo(modo, diaAtual), render: gradeDoDia } : undefined }} /></div>}
        {popover && <PopoverAncorado ancora={popover.ancora} origem={popover.origem} resumo={popover.resumo} onFechar={() => setPopover(null)} />}
        </div>
      )}
      {modo === "quinzenal" && (
        <PlanejamentoQuinzenal
          dias={diasDaQuinzena}
          hoje={paraISO(hoje)}
          rotulo={`${meioDiaLocal(inicioQuinzena).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${meioDiaLocal(diasDaQuinzena[13]).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}`}
          acoes={<AcoesAgenda semSetas modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} onAlocar={() => setAlocarAberto(true)} />}
          tarefas={tarefasDoPlano}
          capacidades={capacidadesSemana}
          onAbrirTarefa={(t, e) => abrirDocumento(`/tarefa/${t.id}`, e.type === "click" ? (e as MouseEvent<HTMLElement>) : undefined)}
          onConcluir={(t, concluida) => editarTarefa(t.id, { status: concluida ? "concluida" : "pendente" })}
          onDefinirPrazo={(t, dia) => editarTarefa(t.id, { due_date: dia })}
          onSelecionarDia={(dia, alvo) => selecionarDia(meioDiaLocal(dia), alvo)}
        />
      )}
      {!tempoHibrido && (modo === "tres_dias" || modo === "semana") && (
        <VisaoTempo concluidas={concluidasNoDia} pedidoAgora={pedidoAgora} modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} diaAtual={diaAtual} hoje={hoje} onSelecionar={selecionarDia} eventos={eventosLocais} tarefas={itensDoPeriodo} blocos={blocosDeTempo} inicioMin={inicioMin} mostrarPrazos={mostrarPrazos} onRemoverItem={removerBloco} onAlocarTarefa={alocarTarefa} onCriarNoHorario={criarTarefaNoHorario} onAbrirTarefaCriada={(id) => abrirDocumento(`/tarefa/${id}`)} onAbrirCriacaoCompleta={() => abrirCaptura("tarefa")} onAlocar={() => setAlocarAberto(true)} encaixe={encaixe} onMudarEncaixe={setEncaixe} onMoverItem={moverItem} onAbrirItem={abrirItemAgenda} />
      )}
      {!tempoHibrido && modo === "dia" && <VisaoTempo concluidas={concluidasNoDia} pedidoAgora={pedidoAgora} modo={modo} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} diaAtual={diaAtual} hoje={hoje} onSelecionar={selecionarDia} eventos={eventosLocais} tarefas={itensDoPeriodo} blocos={blocosDeTempo} inicioMin={inicioMin} mostrarPrazos={mostrarPrazos} onRemoverItem={removerBloco} onAlocarTarefa={alocarTarefa} onCriarNoHorario={criarTarefaNoHorario} onAbrirTarefaCriada={(id) => abrirDocumento(`/tarefa/${id}`)} onAbrirCriacaoCompleta={() => abrirCaptura("tarefa")} onAlocar={() => setAlocarAberto(true)} encaixe={encaixe} onMudarEncaixe={setEncaixe} onMoverItem={moverItem} onAbrirItem={abrirItemAgenda} />}
      {(modo === "seis_meses" || modo === "anual") && <VisaoPeriodos modo={modo} diaAtual={diaAtual} hoje={hoje} itens={[...itensDoPeriodo.flatMap((t) => itensDaTarefa(t, { mostrarPrazos })), ...eventosLocais.map(itemDoEvento)]} concluidas={concluidasNoDia} onMudarModo={setModo} onHoje={irParaHoje} onNavegar={navegarPeriodo} onAbrirEvento={() => setCriadorEventoAberto(true)} onSelecionar={selecionarDia} onAbrirMes={(mes) => { setDiaAtual(mes); setModo("mes"); }} />}
      </div>

      {tarefasAbertas && <PopupTarefas onMaximizar={setMaximizadoAberto} sheet={!desktop} eventosDoDia={eventosLocais.filter((ev) => ev.inicio === paraISO(diaFoco))} onAbrirEvento={(ev, manterAberto) => { if (!manterAberto) setTarefasAbertas(false); if (ev.transacaoId) { abrirDocumento(`/cofre/transacao/${ev.transacaoId}`); return; } if (ev.recorrenciaId) { navigate("/cofre/recorrencias"); return; } if (!desktop && ev.servidorId) { navigate(`/eventos?evento=${encodeURIComponent(ev.servidorId)}${ev.ocorrencia ? `&ocorrencia=${encodeURIComponent(ev.ocorrencia)}` : ""}`); return; } setEventoEmEdicao(ev.servidorId ? { id: ev.servidorId, ocorrencia: ev.ocorrencia } : null); }} key={`${modo}-${dataStr}`} ancora={ancoraPopup} dia={diaFoco} blocos={blocos} concluidasDoDia={concluidasNoDia.get(paraISO(diaFoco)) ?? []} capacidade={capacidade} semRotina={semRotina} erro={erro} pendentes={pendentes} onFechar={() => setTarefasAbertas(false)} onAjustarRotina={() => navigate("/perfil/rotina")} abrirDocumento={abrirDocumento} visaoDia={gradeDoDia(paraISO(diaFoco))} />}
      {avisoMover && (
        <div role="alert" className="ecos-fade-in absolute left-1/2 top-3 z-40 flex max-w-[90%] -translate-x-1/2 items-start gap-2 rounded-xl border border-error/40 bg-base px-4 py-3 text-sm text-error shadow-nav">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>{avisoMover}</span>
          <button type="button" onClick={() => setAvisoMover(null)} aria-label="Dispensar aviso" className="ml-1 rounded p-0.5 text-text-muted hover:bg-surface-2"><X size={14} /></button>
        </div>
      )}
      {alocarAberto && <AlocarTempoDialog encaixe={encaixe} onFechar={() => setAlocarAberto(false)} onAlocar={(tarefa, destino) => { setAlocarAberto(false); void alocarTarefa(tarefa, destino); }} />}
      <EventoDialog sobreTudo={maximizadoAberto} aberto={criadorEventoAberto || eventoEmEdicao !== null} eventoId={eventoEmEdicao?.id ?? null} ocorrencia={eventoEmEdicao?.ocorrencia ?? null} diaInicial={diaAtual} categorias={categoriasEvento} eventosNoPeriodo={eventosLocais} passoMin={encaixe} onCategoriasAlteradas={notificar} onFechar={() => { setCriadorEventoAberto(false); setEventoEmEdicao(null); }} onSalvo={() => { setCriadorEventoAberto(false); setEventoEmEdicao(null); notificar(); }} />
    </div>
  );
}

const PERIODOS: OpcaoMenu<ModoAgenda>[] = [
  { valor: "dia", rotulo: "Dia", icone: Sun, cor: TOM.alerta }, { valor: "tres_dias", rotulo: "3 dias", icone: Columns3, cor: TOM.ciano },
  { valor: "semana", rotulo: "Semana", icone: CalendarDays, cor: TOM.sucesso }, { valor: "quinzenal", rotulo: "Quinzenal", icone: CalendarRange, cor: TOM.violeta },
  { valor: "mes", rotulo: "Mensal", icone: LayoutGrid, cor: TOM.aco }, { valor: "seis_meses", rotulo: "6 meses", icone: PanelTop, cor: TOM.ciano }, { valor: "anual", rotulo: "Anual", icone: CalendarClock, cor: TOM.erro },
];
/** Relógio que reage ao botão pai (`group`): no hover os ponteiros avançam um pouco; ao apertar, dão voltas (as horas passam). */
function RelogioAnimado() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <g style={{ transformOrigin: "12px 12px" }} className="transition-transform duration-500 ease-out group-hover:rotate-[30deg] group-active:rotate-[360deg] group-active:duration-700"><line x1="12" y1="12" x2="12" y2="7" /></g>
      <g style={{ transformOrigin: "12px 12px" }} className="transition-transform duration-500 ease-out group-hover:rotate-[90deg] group-active:rotate-[1440deg] group-active:duration-700"><line x1="12" y1="12" x2="16" y2="12" /></g>
    </svg>
  );
}

function AcoesAgenda({ modo, onMudarModo, onHoje, onNavegar = () => {}, onAbrirEvento = () => {}, onAlocar, semSetas = false }: { semSetas?: boolean; modo: ModoAgenda; onMudarModo: (modo: ModoAgenda) => void; onHoje: (alvo: HTMLElement) => void; onNavegar?: (direcao: number) => void; onAbrirEvento?: () => void; onAlocar?: () => void }) {
  const atual = PERIODOS.find((periodo) => periodo.valor === modo);
  const Icone = atual?.icone ?? CalendarDays;
  return <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">{!semSetas && <button onClick={() => onNavegar(-1)} className="group flex max-lg:hidden h-9 w-8 items-center justify-center rounded-lg border sm:w-9 border-border bg-surface-1 text-text-muted transition-all hover:bg-surface-2 hover:text-text-primary active:scale-95" aria-label="Período anterior"><ChevronLeft size={18} className="transition-transform duration-300 ease-out group-hover:-translate-x-1 group-active:-translate-x-2.5 group-active:duration-500" /></button>}<MenuSuspenso ariaLabel="Escolher período da agenda" valor={modo} opcoes={PERIODOS} onChange={onMudarModo} corAtiva={atual?.cor ?? TOM.aco} classeGatilho="group flex h-9 items-center gap-2 rounded-lg border border-border bg-surface-1 px-2.5 text-sm font-medium text-text-secondary transition-all sm:px-3 hover:bg-surface-2 hover:text-text-primary active:scale-95" gatilho={() => <><Icone size={16} className="transition-transform duration-300 ease-out group-hover:-rotate-12 group-hover:scale-125 group-active:rotate-[360deg] group-active:scale-90 group-active:duration-700" /><span>{atual?.rotulo}</span></>} />{!semSetas && <button onClick={() => onNavegar(1)} className="group flex max-lg:hidden h-9 w-8 items-center justify-center rounded-lg border sm:w-9 border-border bg-surface-1 text-text-muted transition-all hover:bg-surface-2 hover:text-text-primary active:scale-95" aria-label="Próximo período"><ChevronRight size={18} className="transition-transform duration-300 ease-out group-hover:translate-x-1 group-active:translate-x-2.5 group-active:duration-500" /></button>}<button onClick={(e) => onHoje(e.currentTarget)} className="rounded-lg border border-border bg-surface-1 px-2.5 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary sm:px-3">Hoje</button><button onClick={onAbrirEvento} className="group flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-1 px-3 text-sm font-medium text-text-secondary transition-all hover:bg-surface-2 hover:text-text-primary active:scale-95"><Plus size={16} className="transition-transform duration-500 ease-out group-hover:rotate-90 group-active:rotate-[450deg] group-active:duration-700" /><span className="hidden sm:inline">Evento</span><span className="sr-only sm:hidden">Novo evento</span></button>{onAlocar && <button onClick={onAlocar} className="group flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-1 px-3 text-sm font-medium text-text-secondary transition-all hover:bg-surface-2 hover:text-text-primary active:scale-95"><RelogioAnimado /><span className="hidden sm:inline">Alocar tempo</span><span className="sr-only sm:hidden">Alocar tempo</span></button>}</div>;
}

/**
 * Chip do mês por tipo, para a grade não virar um bloco âmbar só:
 * evento = cor da categoria (no style); tarefa = neutro com a barra da prioridade; prazo = contorno discreto, só a
 * bandeira em âmbar; Cofre = a cor do lançamento/conta (no style).
 */
function estiloChipMes(item: ItemAgenda): { classe: string; barra?: string } {
  if (item.tipo === "evento") return { classe: "pl-2" };
  if (item.tipo === "prazo") return { classe: "border border-dashed border-warning/40 bg-transparent text-text-secondary" };
  const alta = item.classe.includes("error");
  return { classe: "bg-surface-2 pl-2 text-text-primary", barra: alta ? "rgb(var(--ecos-error-rgb, 239 68 68))" : "rgb(var(--ecos-cyan-rgb, 34 211 238))" };
}

/** "Novembro de 2026" (só a primeira letra maiúscula; `capitalize` virava "Novembro De 2026"). */
function nomeDoMes(d: Date): string {
  const nome = d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return nome.charAt(0).toUpperCase() + nome.slice(1);
}

function VisaoMes({ filtros, semCabecalho, onMoverParaDia, onAbrirItem, modo, onMudarModo, onHoje, onNavegar, onAbrirEvento, diaAtual, hoje, itens, eventos, concluidas, marcado, aoMarcar, aoHojeRecolhido, renderDia, onSelecionar, onAlocarTarefa, mostrarPrazos, onAlocar }: { aoMarcar: (d: Date) => void; aoHojeRecolhido: () => void; renderDia: (dia: Date) => import("react").ReactNode; eventos: EventoLocal[]; onAbrirItem: (item: ItemAgenda, e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void; modo: ModoAgenda; onMudarModo: (modo: ModoAgenda) => void; onHoje: (alvo: HTMLElement) => void; onNavegar: (direcao: number) => void; onAbrirEvento: () => void; diaAtual: Date; hoje: Date; itens: TarefaResumo[]; concluidas: Map<string, TarefaResumo[]>; marcado: Date | null; onSelecionar: (d: Date, alvo?: HTMLElement) => void; onAlocarTarefa: (tarefa: TarefaArrastavel, dia: string) => void; mostrarPrazos: boolean; onAlocar?: () => void; semCabecalho?: boolean; filtros?: FiltrosAgenda; onMoverParaDia?: (item: ItemArrastadoMes, dia: string) => void }) {
  const { offset, totalDias, ano, mes } = gerarDiasDoMes(diaAtual);
  // Celular: o mês abre "expandido" (células retangulares, com os itens por título) e pode ser recolhido (células quadradas, só pontinhos)
  // arrastando a alça embaixo da grade; no recolhido, a lista do dia selecionado ocupa o espaço que sobra.
  const desktopMes = useIsDesktop();
  const [expandido, setExpandido] = useState(lerMesExpandido);
  const recolhido = !desktopMes && !expandido;
  const hojeDoMes = (alvo: HTMLElement) => (recolhido ? aoHojeRecolhido() : onHoje(alvo));
  // Recolhido, tocar num dia só o marca: o resumo aparece embaixo, sem abrir a folha.
  const tocarNoDia = (d: Date, alvo?: HTMLElement) => (recolhido ? aoMarcar(d) : onSelecionar(d, alvo));
  const mudarExpandido = (valor: boolean) => { setExpandido(valor); try { localStorage.setItem(CHAVE_MES_EXPANDIDO, valor ? "1" : "0"); } catch { /* sem armazenamento: só vale nesta sessão */ } };
  // Uma tarefa arrastada de uma lista pode cair num dia do mês: o dia sob o ponteiro ganha destaque e, ao soltar, recebe o tempo dela.
  const [diaSobre, setDiaSobre] = useState<string | null>(null);
  useOuvirArrasteTarefa((e) => {
    if (e.fase === "cancelar") return setDiaSobre(null);
    const dia = (document.elementsFromPoint?.(e.x, e.y) ?? []).map((el) => el.closest<HTMLElement>("[data-dia-mes]")).find(Boolean)?.dataset.diaMes ?? null;
    if (e.fase === "mover") return setDiaSobre(dia);
    setDiaSobre(null);
    if (dia) onAlocarTarefa(e.tarefa, dia);
  });
  const nomeMes = nomeDoMes(diaAtual);
  // A altura de cada linha do mês decide quantos itens cabem por célula (o resto vira "+N itens").
  const gradeMes = useRef<HTMLDivElement>(null);
  // Só as semanas que o mês usa (5 ou 6): a sexta linha só do mês seguinte era espaço morto.
  const linhasMes = Math.ceil((offset + totalDias) / 7);
  const [larguraGrade, setLarguraGrade] = useState(0);
  const areaMes = useRef<HTMLDivElement>(null);
  const [alturaArea, setAlturaArea] = useState(0);
  // Celular: arrastar a própria grade para baixo expande, para cima recolhe (sem alça).
  const gestoMes = useRef<{ x0: number; y0: number; moveu: boolean } | null>(null);
  const arrastou = useRef(false);
  // Recolhido: a grade vira quadrada (altura = 6/7 da largura) e a lista do dia ocupa o resto; a troca anima o flex.
  const estiloGrade = alturaArea && larguraGrade ? { flex: "none", height: recolhido ? Math.round(larguraGrade * linhasMes / 7) : alturaArea, transition: "height 260ms cubic-bezier(0.4, 0, 0.2, 1)" } : {};
  const arrastoMes = desktopMes ? {} : {
    style: { touchAction: "pan-x" as const, userSelect: "none" as const, ...estiloGrade },
    onClickCapture: (e: import("react").MouseEvent) => { if (arrastou.current) { e.preventDefault(); e.stopPropagation(); arrastou.current = false; } },
    onPointerDown: (e: import("react").PointerEvent) => { gestoMes.current = { x0: e.clientX, y0: e.clientY, moveu: false }; arrastou.current = false; },
    onPointerMove: (e: import("react").PointerEvent) => {
      const g = gestoMes.current;
      if (!g || g.moveu) return;
      const dy = e.clientY - g.y0;
      if (dy > 28 && !expandido) { g.moveu = true; arrastou.current = true; mudarExpandido(true); }
      else if (dy < -28 && expandido) { g.moveu = true; arrastou.current = true; mudarExpandido(false); }
    },
    // Com o mouse não há eventos de toque: arrastar para o lado troca o mês (no toque, quem faz isso é o gesto da Agenda).
    onPointerUp: (e: import("react").PointerEvent) => {
      const g = gestoMes.current;
      gestoMes.current = null;
      if (!g || g.moveu || e.pointerType !== "mouse") return;
      const dx = e.clientX - g.x0;
      const dy = e.clientY - g.y0;
      if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
      arrastou.current = true;
      onNavegar(dx < 0 ? 1 : -1);
    },
    onPointerCancel: () => { gestoMes.current = null; },
  };
  const [alturaLinha, setAlturaLinha] = useState(0);
  useEffect(() => {
    const el = gradeMes.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const area = areaMes.current;
    const medir = () => { setAlturaLinha(el.clientHeight / linhasMes); setLarguraGrade(el.clientWidth); if (area) setAlturaArea(area.clientHeight); };
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    if (area) observador.observe(area);
    return () => observador.disconnect();
  }, [linhasMes]);
  // Agrupa por dia uma única vez por mudança de dados: antes cada uma das 42 células refazia flatMap/filter sobre tudo.
  const { tarefasPorDia, eventosPorDia } = useMemo(() => {
    const tarefasPorDia = new Map<string, ItemAgenda[]>();
    const passa = (tipo: TipoAgenda) => !filtros || filtros[tipo];
    for (const t of itens) for (const i of itensDaTarefa(t, { mostrarPrazos })) { if (!passa(tipoDoItem(i))) continue; const l = tarefasPorDia.get(i.dia); if (l) l.push(i); else tarefasPorDia.set(i.dia, [i]); }
    const eventosPorDia = new Map<string, EventoLocal[]>();
    for (const e of eventos) { if (!passa(tipoDoItem({ ...e, tipo: "evento" }))) continue; const l = eventosPorDia.get(e.inicio); if (l) l.push(e); else eventosPorDia.set(e.inicio, [e]); }
    return { tarefasPorDia, eventosPorDia };
  }, [itens, eventos, mostrarPrazos, filtros]);

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-base lg:rounded-xl lg:border lg:border-border">
      {!semCabecalho && <div className="flex flex-col items-start gap-2 pb-2 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:border-b lg:border-border lg:px-5 lg:py-4 lg:pb-4">
        <div><p className="hidden text-xs font-medium uppercase tracking-[0.12em] text-text-muted lg:block">Calendário</p><h1 className="font-display text-xl lg:text-2xl text-text-primary">{nomeMes}</h1></div>
        <AcoesAgenda modo={modo} onMudarModo={onMudarModo} onHoje={hojeDoMes} onNavegar={onNavegar} onAbrirEvento={onAbrirEvento} onAlocar={onAlocar} />
      </div>}
      <div data-cabecalho-semana className="grid grid-cols-7 border-b border-border bg-surface-1">
        {(primeiroDiaDaSemana() ? ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"] : ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"]).map((nome) => <div key={nome} className="border-r border-border px-1 py-2 text-center text-xs font-medium text-text-muted last:border-r-0 lg:px-3 lg:text-left"><span className="lg:hidden" aria-label={nome}>{nome[0]}</span><span className="hidden lg:inline">{nome}</span></div>)}
      </div>
      <div ref={areaMes} className="flex min-h-0 flex-1 flex-col overflow-hidden"><div ref={gradeMes} {...{ ...arrastoMes, style: undefined }} className="grid min-h-0 flex-1 grid-cols-7 overflow-hidden" style={{ ...arrastoMes.style, gridTemplateRows: `repeat(${linhasMes}, minmax(0, 1fr))` }}>
        {Array.from({ length: linhasMes * 7 }, (_, indice) => {
          const numeroDoDia = indice - offset + 1;
          if (numeroDoDia < 1 || numeroDoDia > totalDias) {
            // Dias do mês anterior e do seguinte completam a grade, bem esmaecidos; tocar neles abre o dia como qualquer outro.
            const vizinho = new Date(ano, mes, numeroDoDia);
            return <div key={`vizinho-${indice}`} className="border-b border-r border-border bg-surface-1 p-1 last:border-r-0 lg:p-2"><button type="button" aria-label={`Abrir ${vizinho.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}`} onClick={(e) => tocarNoDia(vizinho, e.currentTarget.closest<HTMLElement>("div") ?? e.currentTarget)} className="mx-auto flex h-7 w-7 items-center justify-center rounded-full text-sm text-text-muted opacity-40">{vizinho.getDate()}</button></div>;
          }
          const data = new Date(ano, mes, numeroDoDia);
          // Mesma regra da grade: agendada = um cartão; prazo (se ligado) = marca, e no mesmo dia do agendamento vai no próprio cartão.
          const tarefasDoDia = tarefasPorDia.get(paraISO(data)) ?? [];
          // Eventos (os do Google e os só do Ecos) primeiro: dia inteiro, depois por horário; então tarefas e prazos.
          const eventosDoDia = (eventosPorDia.get(paraISO(data)) ?? []).slice().sort((a, b) => (a.minutos ?? -1) - (b.minutos ?? -1) || a.titulo.localeCompare(b.titulo, "pt-BR")).map(itemDoEvento);
          // Ordem fixa: eventos, tarefas e, por último, lançamentos do Cofre.
          const itensDoDia = [...eventosDoDia.filter((i) => !i.transacao), ...tarefasDoDia, ...eventosDoDia.filter((i) => i.transacao)];
          const { visiveis: cabem, resto } = calcularVisiveis(itensDoDia.length, alturaLinha, semCabecalho ? RESERVA_CELULA_COMPACTA_PX : undefined);
          const ativo = !!marcado && paraISO(data) === paraISO(marcado);
          const ehHoje = paraISO(data) === paraISO(hoje);
          const iso = paraISO(data);
          const concluidasDoDia = concluidas.get(iso) ?? [];
          const soltar = onMoverParaDia ? {
            onDragOver: (e: import("react").DragEvent) => { if (!temArrasteMes(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (diaSobre !== iso) setDiaSobre(iso); },
            onDragLeave: (e: import("react").DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDiaSobre((d) => (d === iso ? null : d)); },
            onDrop: (e: import("react").DragEvent) => { const a = lerArrasteMes(e); setDiaSobre(null); if (!a) return; e.preventDefault(); onMoverParaDia(a, iso); },
          } : {};
          return <div key={numeroDoDia} data-dia-mes={iso} {...soltar} className={`group relative min-h-0 overflow-hidden border-b border-r border-border p-1 text-left lg:min-h-[84px] lg:p-2 transition-colors duration-200 ${diaSobre === iso ? "bg-cyan/10 ring-1 ring-inset ring-cyan/60" : "bg-base"}`}>
            <button type="button" aria-label={`Ver tarefas de ${data.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}`} onClick={(e) => tocarNoDia(data, e.currentTarget.closest<HTMLElement>("[data-dia-mes]") ?? e.currentTarget)} className={semCabecalho
              ? `flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium tabular-nums transition-colors ${classeDiaMes({ ehHoje, ativo })}`
              : `mx-auto flex h-7 w-7 items-center justify-center rounded-full text-sm transition-all duration-300 ease-out hover:-rotate-12 hover:scale-110 active:rotate-[360deg] active:scale-95 active:duration-700 ${classeDiaMes({ ehHoje, ativo })}`}>{numeroDoDia}</button>{concluidasDoDia.length > 0 && <span data-concluidas={concluidasDoDia.length} title={`Concluída${concluidasDoDia.length === 1 ? "" : "s"}: ${concluidasDoDia.map((t) => `${horaLocal(t.concluida_em!)} ${t.titulo}`).join(" · ")}`} className="absolute hidden lg:flex items-center gap-0.5 rounded-pill bg-success/15 px-1 py-0.5 text-[9px] font-semibold text-success lg:right-1.5 lg:top-1.5 lg:px-1.5 lg:text-[10px]"><CheckCircle2 size={11} strokeWidth={2} aria-hidden />{concluidasDoDia.length}<span className="sr-only"> {concluidasDoDia.length === 1 ? "tarefa concluída" : "tarefas concluídas"}</span></span>}{(itensDoDia.length > 0 || concluidasDoDia.length > 0) && <span aria-hidden data-concluidas={concluidasDoDia.length || undefined} className={`mt-1.5 flex-wrap justify-center gap-1 lg:hidden ${recolhido ? "flex" : "hidden"}`}>{itensDoDia.slice(0, 4).map((t) => <i key={t.chave} style={t.tipo === "evento" && t.corHex ? { backgroundColor: t.corHex } : undefined} className={`h-1.5 w-1.5 rounded-full ${corDoPonto(t)}`} />)}{concluidasDoDia.length > 0 && <i className="h-1.5 w-1.5 rounded-full bg-success" />}</span>}{itensDoDia.slice(0, cabem).map((item) => {
              const ehEvento = item.tipo === "evento";
              const arrastavel = !!onMoverParaDia && !item.concluida && item.tipo !== "bloco";
              return <button type="button" key={item.chave} draggable={arrastavel} onDragStart={arrastavel ? (e) => iniciarArrasteMes(e, { chave: item.chave }) : undefined} onDragEnd={() => setDiaSobre(null)} data-marca={item.tipo === "prazo" ? "prazo" : undefined} data-evento={ehEvento ? "" : undefined} title={item.transacao && item.legenda ? `${item.titulo} · ${item.legenda}` : item.titulo} onClick={(e) => onAbrirItem(item, e)} style={ehEvento && item.corHex ? { backgroundColor: `${item.corHex}26`, color: `color-mix(in srgb, ${item.corHex} 70%, var(--ecos-text-primary))`, boxShadow: `inset 3px 0 0 ${item.corHex}` } : estiloChipMes(item).barra ? { boxShadow: `inset 3px 0 0 ${estiloChipMes(item).barra}` } : undefined} className={`mt-1 ${recolhido ? "hidden" : "flex"} h-5 w-full min-w-0 items-center overflow-hidden rounded px-1 text-left text-[10px] leading-5 lg:flex lg:px-1.5 lg:text-[11px] font-medium transition-[filter] hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan ${estiloChipMes(item).classe} ${item.concluida ? "line-through opacity-45" : ""}`}><span className="min-w-0 flex-1 truncate">{(item.tipo === "prazo" || item.comPrazo) && <Flag size={10} aria-label="Prazo" className="mr-1 inline text-warning" />}{!semCabecalho && ehEvento && item.inicioMin !== null && <span className="mr-1 hidden font-mono-value opacity-70 lg:inline">{hhmm(item.inicioMin)}</span>}{item.transacao ? <span className="fonte-cofre">{item.titulo}{item.legenda && <span className="text-[10px] opacity-80"> · {item.legenda}</span>}</span> : item.titulo}</span>{semCabecalho && item.inicioMin !== null && item.tipo !== "prazo" && <span className="ml-1.5 shrink-0 font-mono-value text-[10px] opacity-70">{hhmm(item.inicioMin)}</span>}</button>;
            })}{resto > 0 && semCabecalho && <button type="button" onClick={(e) => tocarNoDia(data, e.currentTarget.closest<HTMLElement>("[data-dia-mes]") ?? e.currentTarget)} className="mt-1 block h-5 px-1.5 text-left text-[11px] leading-5 text-text-muted hover:text-text-primary">{resto} mais…</button>}{resto > 0 && !semCabecalho && <span className={`mt-1 h-5 truncate text-[11px] leading-5 text-text-muted lg:block ${recolhido ? "hidden" : "block"}`}>+{resto}<span className="hidden lg:inline"> {resto === 1 ? "item" : "itens"}</span></span>}
          </div>;
        })}
      </div>
      {recolhido && <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border">{marcado ? renderDia(marcado) : null}</div>}
      </div>
    </section>
  );

}

const CHAVE_MES_EXPANDIDO = "ecos:agenda:mes-expandido";
function lerMesExpandido(): boolean {
  try { return localStorage.getItem(CHAVE_MES_EXPANDIDO) !== "0"; } catch { return true; }
}

/** Cor do pontinho/da barra de um item: evento (a cor dele), prazo, atrasada, tarefa. */
function corDoPonto(t: ItemAgenda): string {
  return t.tipo === "prazo" ? "bg-warning" : t.tipo === "evento" ? "bg-violet" : t.classe.includes("error") ? "bg-error" : "bg-cyan";
}

/** "23 nov – 29 nov 2026": o período das visões de horário. */
function rotuloDoPeriodoTempo(modo: ModoAgenda, diaAtual: Date): string {
  const quantidade = modo === "dia" ? 1 : modo === "tres_dias" ? 3 : 7;
  const inicio = modo === "dia" || modo === "tres_dias" ? diaAtual : inicioDaSemana(diaAtual);
  if (quantidade === 1) { const t = inicio.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }); return t.charAt(0).toUpperCase() + t.slice(1); }
  return `${inicio.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${somarDias(inicio, quantidade - 1).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}`.replace(/\./g, "");
}

function VisaoTempo({ semCabecalho, concluidas, pedidoAgora, modo, onMudarModo, onHoje, onNavegar, onAbrirEvento, diaAtual, hoje, onSelecionar, eventos, tarefas, blocos, inicioMin, mostrarPrazos, encaixe, onMudarEncaixe, onAbrirItem, onMoverItem, onRemoverItem, onAlocarTarefa, onCriarNoHorario, onAbrirTarefaCriada, onAbrirCriacaoCompleta, onAlocar }: { concluidas: Map<string, TarefaResumo[]>; onCriarNoHorario: (dados: NovaTarefaRapida) => Promise<string>; onAbrirTarefaCriada: (id: string) => void; onAbrirCriacaoCompleta: () => void; pedidoAgora: number; modo: ModoAgenda; onMudarModo: (modo: ModoAgenda) => void; onHoje: (alvo: HTMLElement) => void; onNavegar: (direcao: number) => void; onAbrirEvento: () => void; diaAtual: Date; hoje: Date; onSelecionar: (d: Date, alvo?: HTMLElement) => void; eventos: EventoLocal[]; tarefas: TarefaResumo[]; blocos: BlocoPlanejado[]; inicioMin: number; mostrarPrazos: boolean; encaixe: number; onMudarEncaixe: (encaixe: number) => void; onAbrirItem: (item: ItemAgenda, e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void; onMoverItem: (item: ItemAgenda, destino: Posicao, origem: "ponteiro" | "teclado" | "menu") => void; onRemoverItem: (item: ItemAgenda) => void; onAlocarTarefa: (tarefa: TarefaArrastavel, destino: Posicao) => void; onAlocar: () => void; semCabecalho?: boolean }) {
  const quantidade = modo === "dia" ? 1 : modo === "tres_dias" ? 3 : modo === "quinzenal" ? 14 : 7;
  const inicio = modo === "dia" || modo === "tres_dias" ? diaAtual : inicioDaSemana(diaAtual);
  const rotulo = `${inicio.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${somarDias(inicio, quantidade - 1).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}`;
  const inicioISO = paraISO(inicio);
  const dias = useMemo(() => Array.from({ length: quantidade }, (_, indice) => somarDiasISO(inicioISO, indice)), [quantidade, inicioISO]);
  const itens = useMemo(() => {
    const doPeriodo = new Set(dias);
    return [...tarefas.flatMap((t) => itensDaTarefa(t, { mostrarPrazos })), ...blocos.map(itemDoBloco), ...eventos.map(itemDoEvento)].filter((i) => doPeriodo.has(i.dia));
  }, [dias, tarefas, blocos, eventos, mostrarPrazos]);
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-base lg:rounded-xl lg:border lg:border-border">
      {!semCabecalho && <div className="flex flex-col items-start gap-2 pb-2 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:border-b lg:border-border lg:px-5 lg:py-4 lg:pb-4">
        <div><p className="hidden text-xs font-medium uppercase tracking-[0.12em] text-text-muted lg:block">Calendário</p><h1 className="font-display text-xl lg:text-2xl text-text-primary">{rotulo}</h1></div>
        <AcoesAgenda modo={modo} onMudarModo={onMudarModo} onHoje={onHoje} onNavegar={onNavegar} onAbrirEvento={onAbrirEvento} onAlocar={onAlocar} />
      </div>}
      <GradeTempo concluidas={concluidas} rolarParaAgora={pedidoAgora} dias={dias} hoje={paraISO(hoje)} itens={itens} inicioMin={inicioMin} encaixe={encaixe} onMudarEncaixe={onMudarEncaixe} onSelecionarDia={(dia, alvo) => onSelecionar(meioDiaLocal(dia), alvo)} onAbrirItem={onAbrirItem} onMover={onMoverItem} onRemover={onRemoverItem} onAlocarTarefa={onAlocarTarefa} onCriarNoHorario={onCriarNoHorario} onAbrirTarefaCriada={onAbrirTarefaCriada} onAbrirCriacaoCompleta={onAbrirCriacaoCompleta} />
    </section>
  );
}

function VisaoPeriodos({ modo, diaAtual, hoje, itens, concluidas, onMudarModo, onHoje, onNavegar, onAbrirEvento, onSelecionar, onAbrirMes }: { modo: ModoAgenda; diaAtual: Date; hoje: Date; itens: ItemAgenda[]; concluidas: Map<string, TarefaResumo[]>; onMudarModo: (modo: ModoAgenda) => void; onHoje: (alvo: HTMLElement) => void; onNavegar: (direcao: number) => void; onAbrirEvento: () => void; onSelecionar: (d: Date, alvo?: HTMLElement) => void; onAbrirMes: (mes: Date) => void }) {
  const desktop = useIsDesktop();
  const meses = Array.from({ length: modo === "anual" ? 12 : 6 }, (_, indice) => new Date(diaAtual.getFullYear(), (modo === "anual" ? 0 : diaAtual.getMonth()) + indice, 1));
  const porDia = useMemo(() => {
    const mapa = new Map<string, ItemAgenda[]>();
    for (const item of itens) { const lista = mapa.get(item.dia); if (lista) lista.push(item); else mapa.set(item.dia, [item]); }
    return mapa;
  }, [itens]);
  const totalPeriodo = itens.filter((item) => {
    const primeiro = paraISO(meses[0]);
    const ultimoMes = meses[meses.length - 1];
    const ultimo = paraISO(new Date(ultimoMes.getFullYear(), ultimoMes.getMonth() + 1, 0));
    return item.dia >= primeiro && item.dia <= ultimo;
  }).length;

  return <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-base lg:rounded-xl lg:border lg:border-border">
    <div className="flex flex-col items-start gap-2 pb-2 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:border-b lg:border-border lg:px-5 lg:py-4 lg:pb-4">
      <div><p className="hidden text-xs font-medium uppercase tracking-[0.12em] text-text-muted lg:block">Calendário</p><div className="flex items-baseline gap-3"><h1 className="font-display text-xl lg:text-2xl text-text-primary">{modo === "anual" ? diaAtual.getFullYear() : "Próximos 6 meses"}</h1><span className="text-xs text-text-muted">{totalPeriodo} {totalPeriodo === 1 ? "item" : "itens"} no período</span></div></div>
      <AcoesAgenda modo={modo} onMudarModo={onMudarModo} onHoje={onHoje} onNavegar={onNavegar} onAbrirEvento={onAbrirEvento} />
    </div>
    <div className={`min-h-0 flex-1 bg-surface-1/40 ${modo === "anual" ? "overflow-y-auto p-2 lg:overflow-hidden" : "overflow-y-auto p-3 sm:p-4"}`}>
      <div className={`grid gap-2 ${modo === "anual" ? "grid-cols-1 sm:grid-cols-2 lg:h-full lg:grid-cols-4 lg:grid-rows-3" : "gap-3 sm:grid-cols-2 xl:grid-cols-3"}`}>
        {meses.map((mes) => <MiniMes key={paraISO(mes)} compacto={modo === "anual" && desktop} mes={mes} hoje={hoje} diaSelecionado={diaAtual} porDia={porDia} concluidas={concluidas} onSelecionar={onSelecionar} onAbrirMes={onAbrirMes} />)}
      </div>
    </div>
  </section>;
}

function MiniMes({ mes, hoje, diaSelecionado, porDia, concluidas, onSelecionar, onAbrirMes, compacto = false }: { mes: Date; hoje: Date; diaSelecionado: Date; porDia: Map<string, ItemAgenda[]>; concluidas: Map<string, TarefaResumo[]>; onSelecionar: (d: Date, alvo?: HTMLElement) => void; onAbrirMes: (mes: Date) => void; compacto?: boolean }) {
  const { offset, totalDias, ano, mes: indiceMes } = gerarDiasDoMes(mes);
  const inicioMes = paraISO(new Date(ano, indiceMes, 1));
  const fimMes = paraISO(new Date(ano, indiceMes + 1, 0));
  const itensMes = [...porDia.entries()].reduce((total, [dia, lista]) => total + (dia >= inicioMes && dia <= fimMes ? lista.length : 0), 0);
  return <article data-mini-mes={inicioMes} className={`min-h-0 overflow-hidden border border-border bg-base shadow-sm transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-steel-400/50 hover:shadow-md ${compacto ? "flex flex-col rounded-xl p-2" : "rounded-2xl p-3"}`}>
    <div className={`flex items-center justify-between gap-1 ${compacto ? "mb-0.5" : "mb-2"}`}>
      <button type="button" onClick={() => onAbrirMes(mes)} className={`group flex min-w-0 items-center gap-1 rounded-lg text-left font-semibold capitalize text-text-primary hover:text-cyan ${compacto ? "px-1 py-0.5 text-xs" : "px-1 py-1"}`}>
        {mes.toLocaleDateString("pt-BR", { month: "long" })}<ChevronRight size={14} className="text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-cyan" />
      </button>
      <span className={`shrink-0 rounded-pill bg-surface-2 font-medium text-text-muted ${compacto ? "px-1.5 py-px text-[8px]" : "px-2 py-0.5 text-[10px]"}`}>{itensMes} {itensMes === 1 ? "item" : "itens"}</span>
    </div>
    <div className={`grid grid-cols-7 text-center ${compacto ? "min-h-0 flex-1 grid-rows-7" : ""}`}>
      {cabecalhoDaSemana().map((nome, indice) => <span key={`${nome}-${indice}`} className={`font-semibold text-text-muted ${compacto ? "flex items-center justify-center text-[9px]" : "pb-1 text-[9px]"}`}>{nome}</span>)}
      {Array.from({ length: 42 }, (_, indice) => {
        const numero = indice - offset + 1;
        if (numero < 1 || numero > totalDias) return <span key={`v-${indice}`} className={compacto ? "min-h-0" : "h-8"} />;
        const data = new Date(ano, indiceMes, numero);
        const iso = paraISO(data);
        const lista = porDia.get(iso) ?? [];
        const nConcluidas = concluidas.get(iso)?.length ?? 0;
        const ehHoje = iso === paraISO(hoje);
        const selecionado = iso === paraISO(diaSelecionado);
        return <button type="button" key={iso} data-dia-mes={iso} title={`${data.toLocaleDateString("pt-BR", { day: "numeric", month: "long" })}${lista.length ? ` · ${lista.length} ${lista.length === 1 ? "item" : "itens"}` : ""}${nConcluidas ? ` · ${nConcluidas} ${nConcluidas === 1 ? "concluída" : "concluídas"}` : ""}`} onClick={(e) => onSelecionar(data, e.currentTarget)} className={`group/dia relative mx-auto flex flex-col items-center justify-center transition-all duration-150 hover:bg-surface-2 hover:text-text-primary active:scale-90 ${compacto ? "h-full w-full rounded-md text-[11px] md:text-xs" : "h-8 w-8 rounded-lg text-[11px]"} ${selecionado ? "bg-steel-700 font-semibold text-on-steel" : ehHoje ? "font-semibold text-cyan ring-1 ring-inset ring-cyan" : "text-text-secondary"}`}>
          <span>{numero}</span>
          {nConcluidas > 0 && <CheckCircle2 data-concluidas={nConcluidas} aria-hidden size={compacto ? 8 : 9} strokeWidth={2.5} className={`absolute right-0.5 top-0.5 ${selecionado ? "text-white" : "text-success"}`} />}
          {lista.length > 0 && <span className={`absolute flex gap-px ${compacto ? "bottom-0.5" : "bottom-0.5"}`}>{lista.slice(0, compacto ? 2 : 3).map((item) => <i key={item.chave} className={`${compacto ? "h-1 w-1" : "h-1 w-1"} rounded-full ${selecionado ? "bg-white" : item.tipo === "prazo" ? "bg-warning" : item.tipo === "evento" ? "bg-violet" : "bg-cyan"}`} />)}</span>}
        </button>;
      })}
    </div>
  </article>;
}

type AbrirDocumento = (path: string, evento?: MouseEvent<HTMLElement>) => void;

/** O que dizer de um dia sem nada agendado: depende de ele já ter passado, ser hoje ou vir depois — e de ter havido conclusões. */
function textoDiaVazio(dia: string, hoje: string, concluidas: number): { title: string; subtitle: string } | null {
  if (dia < hoje) return concluidas > 0 ? null : { title: "Nada agendado neste dia.", subtitle: "Nenhuma tarefa foi agendada nem concluída nesta data." };
  if (dia === hoje) return { title: concluidas > 0 ? "Nada mais agendado para hoje." : "Nada agendado para hoje.", subtitle: "Encaixe uma tarefa neste dia ou capture algo novo." };
  return { title: "Dia livre.", subtitle: "Sem blocos encaixados — aproveite ou capture algo novo." };
}

function ListaDeTarefas({ blocos, abrirDocumento, dia, concluidas, temEventos = false }: { blocos: TarefaResumo[] | null; abrirDocumento: AbrirDocumento; dia: string; concluidas: number; temEventos?: boolean }) {
  const vazio = textoDiaVazio(dia, paraISO(new Date()), concluidas);
  return (
    <div className="flex flex-col gap-2.5">
      {blocos === null ? <SkeletonAgendaLista itens={3} rotulo="Carregando…" /> : blocos.length === 0 ? (
        vazio && !temEventos && <EmptyState icon={CalendarClock} title={vazio.title} subtitle={vazio.subtitle} />
      ) : blocos.slice().sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? "")).map((t) => <CartaoTarefa key={t.id} tarefa={t} abrirDocumento={abrirDocumento} />)}
    </div>
  );
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Eventos do dia (os do Google e os só do Ecos), no topo do painel: dia inteiro primeiro, depois por horário. */
function EventosDoDia({ eventos, onAbrir, lancamentos = false }: { eventos: EventoLocal[]; onAbrir: (e: EventoLocal) => void; lancamentos?: boolean }) {
  if (eventos.length === 0) return null;
  const ordenados = [...eventos].sort((a, b) => (a.minutos ?? -1) - (b.minutos ?? -1) || a.titulo.localeCompare(b.titulo, "pt-BR"));
  return (
    <section aria-label={lancamentos ? "Lançamentos neste dia" : "Eventos neste dia"} className={lancamentos ? "mt-5" : "mb-5"}>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-text-muted"><CalendarDays size={14} aria-hidden />{lancamentos ? "Lançamentos" : "Eventos"} · {eventos.length}</h3>
      <ul className="flex flex-col gap-2">
        {ordenados.map((e) => {
          const hora = e.legenda ?? (e.minutos === null ? "Dia inteiro" : `${hhmm(e.minutos)} – ${hhmm(Math.min(24 * 60, e.minutos + e.duracaoMin))} · ${formatDuracao(e.duracaoMin)}`);
          const fonte = doCofre(e) ? "fonte-cofre" : "font-mono-value";
          return (
            <li key={e.id}>
              <button type="button" onClick={() => onAbrir(e)} aria-label={`Abrir evento ${e.titulo}`} className="flex w-full items-stretch overflow-hidden rounded-2xl border border-border bg-surface-1 text-left transition-colors hover:bg-surface-2">
                <span aria-hidden className="w-1.5 shrink-0" style={{ backgroundColor: e.corHex ?? "#0891B2" }} />
                <div className="min-w-0 flex-1 px-3 py-3">
                  <p className={`truncate text-[15px] font-medium text-text-primary ${doCofre(e) ? "fonte-cofre" : ""}`}>{e.titulo}</p>
                  <p className={`${fonte} text-xs text-text-muted`}>{hora}{e.local ? ` · ${e.local}` : ""}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2 pr-3 text-text-muted">
                  {e.ocorrencia && <Repeat size={14} aria-label="Repete" />}
                  {e.visibilidade === "google" ? <Cloud size={14} aria-label="Google Calendar" /> : <Lock size={13} aria-label="Só no Ecos" />}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ConcluidasDoDia({ tarefas, abrirDocumento }: { tarefas: TarefaResumo[]; abrirDocumento: AbrirDocumento }) {
  if (tarefas.length === 0) return null;
  return <section aria-label="Concluídas neste dia" className="mt-5"><h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-success"><CheckCircle2 size={14} aria-hidden />Concluídas neste dia · {tarefas.length}</h3><ul className="flex flex-col gap-1.5">{tarefas.map((t) => <li key={t.id}><button type="button" onClick={(e) => abrirDocumento(`/tarefa/${t.id}`, e)} className="flex w-full items-center gap-3 rounded-xl bg-surface-1 px-3 py-2 text-left hover:bg-surface-2"><span className="font-mono-value text-xs text-success">{horaLocal(t.concluida_em!)}</span><span className="min-w-0 flex-1 truncate text-sm text-text-muted line-through">{t.titulo}</span></button></li>)}</ul></section>;
}

function CorpoDoDia({ visao, visaoDia, semRotina, erro, capacidade, pendentes, onAjustarRotina, blocos, dia, concluidasDoDia, abrirDocumento, eventosDoDia, onAbrirEvento }: { eventosDoDia: EventoLocal[]; onAbrirEvento: (e: EventoLocal) => void; visao: "feed" | "dia"; visaoDia: import("react").ReactNode; semRotina: boolean; erro: string | null; capacidade: Capacidade | null; pendentes: number; onAjustarRotina: () => void; blocos: TarefaResumo[] | null; dia: Date; concluidasDoDia: TarefaResumo[]; abrirDocumento: AbrirDocumento }) {
  const desktopCorpo = useIsDesktop();
  if (visao === "dia") return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{visaoDia}</div>;
  return <div className="min-h-0 flex-1 overflow-y-auto p-5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">

          {semRotina && <button onClick={onAjustarRotina} className="mb-4 flex w-full items-start gap-3 rounded-xl border border-steel-400/40 bg-steel-700/15 p-3 text-left text-sm text-text-primary"><CalendarClock size={18} className="shrink-0 text-steel-300" />Você ainda não contou sobre a sua rotina. <span className="font-semibold text-steel-300">Ajustar rotina</span></button>}
          {erro && <div className="mb-4 flex gap-2 rounded-xl border border-error/40 bg-error/10 p-3 text-sm text-error"><AlertTriangle size={16} className="shrink-0" />{erro}</div>}
          {capacidade?.estourado && <div className="mb-4 flex gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm text-text-primary"><AlertTriangle size={18} className="shrink-0 text-warning" /><p>{pendentes} {pendentes === 1 ? "tarefa soma" : "tarefas somam"} {formatDuracao(capacidade.consumido_tarefas_min)}, mas o dia só tem {formatDuracao(capacidade.disponivel_producao_total_min !== undefined ? Math.max(0, capacidade.disponivel_producao_total_min - capacidade.consumido_eventos_externos_min) : capacidade.consumido_tarefas_min)} de produção disponível.</p></div>}
          {desktopCorpo ? <>
          <EventosDoDia eventos={eventosDoDia.filter((e) => !doCofre(e))} onAbrir={onAbrirEvento} />
          <ListaDeTarefas blocos={blocos} abrirDocumento={abrirDocumento} dia={paraISO(dia)} concluidas={concluidasDoDia.length} temEventos={eventosDoDia.length > 0} />
          <ConcluidasDoDia tarefas={concluidasDoDia} abrirDocumento={abrirDocumento} />
          <EventosDoDia lancamentos eventos={eventosDoDia.filter((e) => doCofre(e))} onAbrir={onAbrirEvento} />
          </> : <TimelineDoDia dia={paraISO(dia)} eventos={eventosDoDia} concluidas={concluidasDoDia} onAbrirEvento={onAbrirEvento} />}
  </div>;
}

/** Posições da folha do dia: aberta pela metade, quase em tela cheia. Arrastar a alça ou o cabeçalho troca de uma para outra;
 * arrastar para baixo da metade fecha. */
const PONTOS_FOLHA = [0.55, 0.92];

/** O popup do dia no celular: uma folha que sobe da base, com a mesma lista (ou a grade do dia) da janela do desktop,
 * que também pode ser arrastada para cima/baixo e maximizada no resumo completo do dia (as abas Resumo, Eventos, Tarefas...). */
function FolhaDoDia({ dia, blocos, concluidasDoDia, capacidade, semRotina, erro, pendentes, onFechar: fecharAgora, onAjustarRotina, abrirDocumento, visaoDia, eventosDoDia, onAbrirEvento }: { eventosDoDia: EventoLocal[]; onAbrirEvento: (e: EventoLocal, manterAberto?: boolean) => void; visaoDia: import("react").ReactNode; dia: Date; blocos: TarefaResumo[] | null; concluidasDoDia: TarefaResumo[]; capacidade: Capacidade | null; semRotina: boolean; erro: string | null; pendentes: number; onFechar: () => void; onAjustarRotina: () => void; abrirDocumento: AbrirDocumento }) {
  // Sair também anima: a folha desce e o fundo some antes de a tela ser desmontada.
  const [saindo, setSaindo] = useState(false);
  const alturaSaida = useRef<number | null>(null);
  const onFechar = () => { if (saindo) return; alturaSaida.current = arrasto?.altura ?? alturaDoPonto(fracao); setSaindo(true); window.setTimeout(fecharAgora, 240); };

  const titulo = dia.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  // Título curto e sem cortar: "Qui, 12 de nov."; o ano só aparece (pequeno, embaixo) quando não é o atual.
  const tituloCurto = `${dia.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "")}, ${dia.getDate()} de ${dia.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "")}.`;
  const anoOutro = dia.getFullYear() !== new Date().getFullYear() ? dia.getFullYear() : null;
  const [visao, setVisao] = useState<"feed" | "dia">("feed");
  const [maximizado, setMaximizado] = useState(false);
  const [telaCheia, setTelaCheia] = useState(false);
  const [ponto, setPonto] = useState(PONTOS_FOLHA[0]);
  const [arrasto, setArrasto] = useState<{ altura: number } | null>(null);
  const gesto = useRef<{ id: number; y0: number; h0: number; t0: number; moveu: boolean } | null>(null);
  const alturaDoPonto = (fracao: number) => Math.round(window.innerHeight * fracao);
  // A grade por horários precisa de espaço: abre já no ponto mais alto.
  const fracao = visao === "dia" ? PONTOS_FOLHA[1] : ponto;

  function aoPressionar(e: import("react").PointerEvent<HTMLElement>) {
    // A faixa toda arrasta, botões incluídos: o ponteiro só é capturado ao mover, então um toque simples ainda aciona o botão.
    gesto.current = { id: e.pointerId, y0: e.clientY, h0: alturaDoPonto(fracao), t0: performance.now(), moveu: false };
  }
  function aoMover(e: import("react").PointerEvent<HTMLElement>) {
    const g = gesto.current;
    if (!g || g.id !== e.pointerId) return;
    const dy = e.clientY - g.y0;
    if (!g.moveu && Math.abs(dy) < 4) return;
    if (!g.moveu) e.currentTarget.setPointerCapture?.(e.pointerId);
    g.moveu = true;
    setArrasto({ altura: Math.min(alturaDoPonto(PONTOS_FOLHA[1]), Math.max(120, g.h0 - dy)) });
  }
  function aoSoltar(e: import("react").PointerEvent<HTMLElement>) {
    const g = gesto.current;
    gesto.current = null;
    if (!g || !g.moveu) return;
    const dy = e.clientY - g.y0;
    const velocidade = dy / Math.max(1, performance.now() - g.t0); // px/ms; negativo = para cima
    const alturaFinal = Math.min(alturaDoPonto(PONTOS_FOLHA[1]), Math.max(120, g.h0 - dy));
    setArrasto(null);
    const [meio, alto] = PONTOS_FOLHA.map(alturaDoPonto);
    if (velocidade > 0.6 && fracao === PONTOS_FOLHA[0]) return onFechar();
    if (velocidade < -0.6) { setPonto(PONTOS_FOLHA[1]); return; }
    if (velocidade > 0.6) { setPonto(PONTOS_FOLHA[0]); if (visao === "dia") setVisao("feed"); return; }
    if (alturaFinal < meio * 0.7) return onFechar();
    setPonto(alturaFinal > (meio + alto) / 2 ? PONTOS_FOLHA[1] : PONTOS_FOLHA[0]);
    if (visao === "dia" && alturaFinal <= (meio + alto) / 2) setVisao("feed");
  }
  const alca = { onPointerDown: aoPressionar, onPointerMove: aoMover, onPointerUp: aoSoltar, onPointerCancel: aoSoltar, style: { touchAction: "none" as const } };
  const altura = arrasto?.altura ?? alturaDoPonto(fracao);

  // O resumo completo toma a tela inteira: a folha fica escondida (e volta, no mesmo ponto, quando ele fecha).
  if (maximizado) return <DiaMaximizado dia={dia} hoje={paraISO(dia) === paraISO(new Date())} eventosDoDia={eventosDoDia} tarefasDoDia={blocos} concluidasDoDia={concluidasDoDia} capacidade={capacidade} semRotina={semRotina} onAjustarRotina={onAjustarRotina} onAbrirEvento={(e) => onAbrirEvento(e, true)} abrirDocumento={abrirDocumento} onFechar={() => { setMaximizado(false); onFechar(); }} />;

  return (
    <div className={`fixed inset-0 z-[70] flex items-end ${!saindo && (arrasto?.altura ?? alturaDoPonto(fracao)) > window.innerHeight * 0.75 ? "bg-black/55 backdrop-blur-md" : "bg-black/50"}`} onClick={(e) => { if (e.target === e.currentTarget) onFechar(); }} style={{ opacity: saindo ? 0 : 1, transition: "opacity 240ms ease-out" }}>
      <section role="dialog" aria-modal="true" aria-label={`Tarefas de ${titulo}`} style={{ height: saindo && alturaSaida.current ? alturaSaida.current : altura, transform: saindo ? "translateY(100%)" : undefined, transition: saindo ? "transform 240ms cubic-bezier(0.4, 0, 1, 1)" : arrasto ? "none" : "height 220ms cubic-bezier(0.22, 1, 0.36, 1)" }} className="ecos-fade-in flex w-full flex-col overflow-hidden rounded-t-2xl border-t border-border bg-base pb-[var(--ecos-safe-bottom)] shadow-nav">
        <div {...alca} className="relative z-10 shrink-0 cursor-grab bg-base">
          <div aria-hidden className="mx-auto mt-1.5 h-1 w-10 rounded-full bg-border" />
          <header className="flex items-center justify-between px-4 py-0.5"><div className="min-w-0"><h2 className="font-display text-base leading-tight text-text-primary first-letter:uppercase">{tituloCurto}</h2>{anoOutro && <p className="text-[11px] leading-none text-text-muted">{anoOutro}</p>}</div><div className="flex gap-1"><button type="button" onClick={() => setVisao((v) => (v === "feed" ? "dia" : "feed"))} aria-label={visao === "feed" ? "Ver o dia por horários" : "Ver lista de tarefas"} className={`flex h-9 w-9 items-center justify-center rounded-lg ${visao === "dia" ? "bg-steel-700 text-on-steel" : "text-text-muted active:bg-surface-2"}`}>{visao === "feed" ? <Clock size={17} /> : <ListChecks size={17} />}</button><button type="button" onClick={() => (visao === "dia" ? setTelaCheia(true) : setMaximizado(true))} aria-label={visao === "dia" ? "Ampliar os horários do dia" : "Maximizar o dia"} className="flex h-9 w-9 items-center justify-center rounded-lg text-text-muted active:bg-surface-2"><Maximize2 size={17} /></button><button type="button" onClick={onFechar} aria-label="Fechar tarefas" className="flex h-9 w-9 items-center justify-center rounded-lg text-text-muted active:bg-surface-2"><X size={19} /></button></div></header><div aria-hidden className="pointer-events-none absolute inset-x-0 top-full h-7 bg-gradient-to-b from-base via-base/70 to-transparent" />
        </div>
        <CorpoDoDia eventosDoDia={eventosDoDia} onAbrirEvento={onAbrirEvento} visao={visao} visaoDia={visaoDia} semRotina={semRotina} erro={erro} capacidade={capacidade} pendentes={pendentes} onAjustarRotina={onAjustarRotina} blocos={blocos} dia={dia} concluidasDoDia={concluidasDoDia} abrirDocumento={abrirDocumento} />
      </section>
      {telaCheia && visao === "dia" && <HorariosTelaCheia titulo={titulo} onFechar={() => setTelaCheia(false)}>{visaoDia}</HorariosTelaCheia>}
    </div>
  );
}

/** Mês recolhido no celular: o resumo do dia embaixo do calendário (mesmos comandos da folha: horários e maximizar), sem sobrepor nada. */
function ResumoEmbutido({ dia, blocos, concluidasDoDia, capacidade, semRotina, erro, pendentes, onAjustarRotina, abrirDocumento, visaoDia, eventosDoDia, onAbrirEvento }: Omit<PropsPopup, "ancora" | "onFechar" | "onMaximizar">) {
  const titulo = dia.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  const [visao, setVisao] = useState<"feed" | "dia">("feed");
  const [maximizado, setMaximizado] = useState(false);
  const [telaCheia, setTelaCheia] = useState(false);
  if (maximizado) return <DiaMaximizado dia={dia} hoje={paraISO(dia) === paraISO(new Date())} eventosDoDia={eventosDoDia} tarefasDoDia={blocos} concluidasDoDia={concluidasDoDia} capacidade={capacidade} semRotina={semRotina} onAjustarRotina={onAjustarRotina} onAbrirEvento={(e) => onAbrirEvento(e, true)} abrirDocumento={abrirDocumento} onFechar={() => setMaximizado(false)} />;
  return (
    <>
      <header className="flex shrink-0 items-center justify-between px-4 py-2"><div className="min-w-0"><h2 className="truncate font-display text-base capitalize text-text-primary">{titulo}</h2></div><div className="flex gap-1"><button type="button" onClick={() => setVisao((v) => (v === "feed" ? "dia" : "feed"))} aria-label={visao === "feed" ? "Ver o dia por horários" : "Ver lista de tarefas"} className={`flex h-10 w-10 items-center justify-center rounded-lg ${visao === "dia" ? "bg-steel-700 text-on-steel" : "text-text-muted active:bg-surface-2"}`}>{visao === "feed" ? <Clock size={17} /> : <ListChecks size={17} />}</button><button type="button" onClick={() => (visao === "dia" ? setTelaCheia(true) : setMaximizado(true))} aria-label={visao === "dia" ? "Ampliar os horários do dia" : "Maximizar o dia"} className="flex h-10 w-10 items-center justify-center rounded-lg text-text-muted active:bg-surface-2"><Maximize2 size={17} /></button></div></header>
      <CorpoDoDia eventosDoDia={eventosDoDia} onAbrirEvento={onAbrirEvento} visao={visao} visaoDia={visaoDia} semRotina={semRotina} erro={erro} capacidade={capacidade} pendentes={pendentes} onAjustarRotina={onAjustarRotina} blocos={blocos} dia={dia} concluidasDoDia={concluidasDoDia} abrirDocumento={abrirDocumento} />
      {telaCheia && visao === "dia" && <HorariosTelaCheia titulo={titulo} onFechar={() => setTelaCheia(false)}>{visaoDia}</HorariosTelaCheia>}
    </>
  );
}

/** Celular: os horários do dia em tela cheia. No mês recolhido a grade ocupava só o que sobrava embaixo do calendário, pequeno demais
 * para arrastar tarefas e blocos; aqui ela ganha a tela toda (o voltar do Android e o X fecham). */
function HorariosTelaCheia({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: import("react").ReactNode }) {
  return createPortal(
    <Dialog rotulo={`Horários de ${titulo}`} onFechar={onFechar} fecharNoScrim={false} className="fixed inset-0 z-[80] flex flex-col bg-base pb-[var(--ecos-safe-bottom)] pt-[var(--ecos-safe-top)]">
      <header className="flex shrink-0 items-center justify-between border-b border-border bg-surface-1 px-4 py-2"><div className="min-w-0"><p className="text-[11px] font-medium uppercase tracking-wide text-text-muted">Horários</p><h2 className="truncate font-display text-base capitalize text-text-primary">{titulo}</h2></div><button type="button" onClick={onFechar} aria-label="Fechar horários" className="flex h-10 w-10 items-center justify-center rounded-lg text-text-muted active:bg-surface-2"><X size={19} /></button></header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
    </Dialog>,
    document.body,
  );
}

type PropsPopup = { onMaximizar?: (aberto: boolean) => void; eventosDoDia: EventoLocal[]; onAbrirEvento: (e: EventoLocal, manterAberto?: boolean) => void; visaoDia: import("react").ReactNode; ancora: AncoraPopup | null; dia: Date; blocos: TarefaResumo[] | null; concluidasDoDia: TarefaResumo[]; capacidade: Capacidade | null; semRotina: boolean; erro: string | null; pendentes: number; onFechar: () => void; onAjustarRotina: () => void; abrirDocumento: AbrirDocumento };

/** Desktop: janela flutuante ancorada no dia. Celular: folha que sobe da base. */
function PopupTarefas({ sheet, ...props }: PropsPopup & { sheet: boolean }) {
  return sheet ? <FolhaDoDia {...props} /> : <PopupJanela {...props} />;
}

function PopupJanela({ onMaximizar, ancora, dia, blocos, concluidasDoDia, capacidade, semRotina, erro, pendentes, onFechar, onAjustarRotina, abrirDocumento, visaoDia, eventosDoDia, onAbrirEvento }: { onMaximizar?: (aberto: boolean) => void; eventosDoDia: EventoLocal[]; onAbrirEvento: (e: EventoLocal, manterAberto?: boolean) => void; visaoDia: import("react").ReactNode; ancora: AncoraPopup | null; dia: Date; blocos: TarefaResumo[] | null; concluidasDoDia: TarefaResumo[]; capacidade: Capacidade | null; semRotina: boolean; erro: string | null; pendentes: number; onFechar: () => void; onAjustarRotina: () => void; abrirDocumento: AbrirDocumento }) {
  const titulo = dia.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  const janelaRef = useRef<HTMLElement>(null);
  const [maximizado, setMaximizado] = useState(false);
  useEffect(() => { onMaximizar?.(maximizado); return () => onMaximizar?.(false); }, [maximizado, onMaximizar]);
  const [visao, setVisao] = useState<"feed" | "dia">("feed");
  const [interagindo, setInteragindo] = useState(false);
  const [animarEntrada, setAnimarEntrada] = useState(false);
  const [rect, setRect] = useState({ left: 16, top: 16, width: 360, height: 500 });
  const gesto = useRef<{ tipo: "mover" | "redimensionar"; x: number; y: number; rect: typeof rect } | null>(null);

  // O popup cabe sempre na parte VISÍVEL do painel (interseção com a janela do navegador), não só no painel: com a página
  // rolada ou a janela redimensionada o painel pode passar do viewport. Recalcula ao redimensionar.
  const limitesVisiveis = () => {
    const pai = janelaRef.current?.parentElement?.getBoundingClientRect();
    if (!pai) return null;
    const esquerda = Math.max(0, -pai.left), topo = Math.max(0, -pai.top);
    const direita = Math.min(pai.width, window.innerWidth - pai.left), base = Math.min(pai.height, window.innerHeight - pai.top);
    return { esquerda, topo, largura: Math.max(0, direita - esquerda), altura: Math.max(0, base - topo) };
  };
  const posicionar = () => {
    const v = limitesVisiveis();
    if (!v) return;
    const margem = 12;
    const largura = Math.max(0, Math.min(380, v.largura - margem * 2));
    const altura = Math.max(0, Math.min(540, v.altura - margem * 2));
    const minEsq = v.esquerda + margem, maxEsq = Math.max(minEsq, v.esquerda + v.largura - largura - margem);
    const minTopo = v.topo + margem, maxTopo = Math.max(minTopo, v.topo + v.altura - altura - margem);
    // Alinhado à coluna clicada: centralizar o painel deslocava o foco visual para longe do dia que originou a ação.
    const esquerda = ancora ? Math.min(Math.max(minEsq, ancora.left), maxEsq) : maxEsq;
    const cabeAbaixo = !!ancora && ancora.top + ancora.height + altura + margem <= v.topo + v.altura;
    const topoDesejado = ancora ? (cabeAbaixo ? ancora.top + ancora.height + 10 : ancora.top - altura - 10) : v.topo + 56;
    setRect({ left: esquerda, top: Math.min(Math.max(minTopo, topoDesejado), maxTopo), width: largura, height: altura });
  };
  useLayoutEffect(posicionar, [ancora, dia]);
  useEffect(() => {
    if (maximizado) return;
    window.addEventListener("resize", posicionar);
    return () => window.removeEventListener("resize", posicionar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ancora, dia, maximizado]);
  // Teclado: Esc fecha o popup (quando não está maximizado, que tem o próprio Esc).
  useEffect(() => {
    if (maximizado) return;
    const tecla = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) onFechar(); };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [onFechar, maximizado]);

  // A posição contextual precisa estar aplicada antes da primeira animação;
  // caso contrário o browser usa a posição inicial (canto do painel) como origem.
  // A janela nasce do próprio número do dia: parte do retângulo dele e cresce até a posição final.
  useEffect(() => {
    const quadro = requestAnimationFrame(() => {
      setAnimarEntrada(true);
      const el = janelaRef.current;
      if (!el || !ancora || typeof el.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      el.animate(
        [{ opacity: 0, transform: "scale(0.85)" }, { opacity: 1, transform: "scale(1)" }],
        { duration: 140, easing: "ease-out" },
      );
    });
    return () => cancelAnimationFrame(quadro);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clicar fora do popup fecha; o clique num dia seguinte reabre já no novo dia.
  useEffect(() => {
    if (maximizado) return;
    const fora = (e: globalThis.PointerEvent) => {
      if (!janelaRef.current?.contains(e.target as Node)) onFechar();
    };
    document.addEventListener("pointerdown", fora);
    return () => document.removeEventListener("pointerdown", fora);
  }, [onFechar, maximizado]);

  function iniciar(e: PointerEvent<HTMLElement>, tipo: "mover" | "redimensionar") {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesto.current = { tipo, x: e.clientX, y: e.clientY, rect };
    setInteragindo(true);
  }
  function mover(e: PointerEvent<HTMLElement>) {
    const inicio = gesto.current;
    const pai = janelaRef.current?.parentElement?.getBoundingClientRect();
    if (!inicio || !pai) return;
    const dx = e.clientX - inicio.x;
    const dy = e.clientY - inicio.y;
    const margem = 12;
    if (inicio.tipo === "mover") setRect({ ...inicio.rect, left: Math.min(Math.max(margem, inicio.rect.left + dx), Math.max(margem, pai.width - inicio.rect.width - margem)), top: Math.min(Math.max(margem, inicio.rect.top + dy), Math.max(margem, pai.height - inicio.rect.height - margem)) });
    else setRect({ ...inicio.rect, width: Math.min(Math.max(Math.min(300, pai.width - inicio.rect.left - margem), inicio.rect.width + dx), pai.width - inicio.rect.left - margem), height: Math.min(Math.max(Math.min(300, pai.height - inicio.rect.top - margem), inicio.rect.height + dy), pai.height - inicio.rect.top - margem) });
  }
  function encerrar() { gesto.current = null; setInteragindo(false); }
  const origemX = ancora ? Math.min(100, Math.max(0, ((ancora.left + ancora.width / 2 - rect.left) / Math.max(1, rect.width)) * 100)) : 50;
  const origemY = ancora && ancora.top < rect.top ? "0%" : ancora ? "100%" : "50%";

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      <section ref={janelaRef} role="dialog" aria-modal="false" aria-label={`Tarefas de ${titulo}`} className={`${animarEntrada ? (ancora ? "" : "agenda-popup-entra") : "opacity-0"} pointer-events-auto absolute flex flex-col overflow-hidden rounded-xl border bg-base shadow-nav ${interagindo ? "border-cyan/70" : "border-border"} ${interagindo || !animarEntrada ? "" : "transition-[left,top,width,height] duration-200 ease-out"}`} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, transformOrigin: `${origemX}% ${origemY}` }}>
        <header onPointerDown={(e) => { if (!(e.target as HTMLElement).closest("button")) iniciar(e, "mover"); }} onPointerMove={mover} onPointerUp={encerrar} onPointerCancel={encerrar} className={`flex shrink-0 items-center justify-between border-b border-border bg-surface-1 px-3 py-2 ${interagindo ? "cursor-grabbing" : "cursor-grab"}`}><div className="min-w-0"><p className="text-[11px] font-medium uppercase tracking-wide text-text-muted">Agenda</p><h2 className="truncate font-display text-base capitalize text-text-primary">{titulo}</h2></div><div className="flex gap-1"><button type="button" onClick={() => setVisao((v) => (v === "feed" ? "dia" : "feed"))} title={visao === "feed" ? "Ver o dia por horários" : "Ver lista de tarefas"} aria-label={visao === "feed" ? "Ver o dia por horários" : "Ver lista de tarefas"} className={`flex h-8 w-8 items-center justify-center rounded-md ${visao === "dia" ? "bg-steel-700 text-on-steel" : "text-text-muted hover:bg-surface-2"}`}>{visao === "feed" ? <Clock size={15} /> : <ListChecks size={15} />}</button><button type="button" onClick={() => setMaximizado(true)} title="Maximizar o dia" aria-label="Maximizar o dia" className="flex h-8 w-8 items-center justify-center rounded-md text-text-muted transition-transform hover:scale-110 hover:bg-surface-2 hover:text-text-primary"><Maximize2 size={15} /></button><button type="button" onClick={onFechar} aria-label="Fechar tarefas" className="flex h-8 w-8 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"><X size={17} /></button></div></header>
        <CorpoDoDia eventosDoDia={eventosDoDia} onAbrirEvento={onAbrirEvento} visao={visao} visaoDia={visaoDia} semRotina={semRotina} erro={erro} capacidade={capacidade} pendentes={pendentes} onAjustarRotina={onAjustarRotina} blocos={blocos} dia={dia} concluidasDoDia={concluidasDoDia} abrirDocumento={abrirDocumento} />
        <div aria-hidden onPointerDown={(e) => iniciar(e, "redimensionar")} onPointerMove={mover} onPointerUp={encerrar} onPointerCancel={encerrar} className="absolute bottom-0 right-0 h-5 w-5 cursor-nwse-resize" />
        {maximizado && <DiaMaximizado dia={dia} hoje={paraISO(dia) === paraISO(new Date())} eventosDoDia={eventosDoDia} tarefasDoDia={blocos} concluidasDoDia={concluidasDoDia} capacidade={capacidade} semRotina={semRotina} onAjustarRotina={onAjustarRotina} onAbrirEvento={(e) => onAbrirEvento(e, true)} abrirDocumento={abrirDocumento} onFechar={() => setMaximizado(false)} />}
      </section>
    </div>
  );
}
