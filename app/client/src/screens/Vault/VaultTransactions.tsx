import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowDownLeft, ArrowUp, ArrowUpRight, Check, ChevronDown, Columns3, Clock3, Grid2X2, History, List, ListChecks, Plus, RefreshCw, Repeat, Search, SlidersHorizontal, SquarePen, Table2, Tag, Trash2, X } from "lucide-react";
import { bloqueioDeMensalidade, financeiro, vault, type CategoriaApi, type ContaApi, type FormaPagamentoApi, type TransacaoApi } from "@/lib/api";
import { BloqueioReajuste, type BloqueioPendente } from "./mensalidades/BloqueioReajuste";
import { formatMoeda, isoDoSqlite } from "@/lib/format";
import { centavosDoCampo } from "./recorrencias/ocorrencias";
import { sequenciaExportacao } from "@/lib/sequencia-exportacao";
import { publicarListaDeLancamentos } from "@/lib/lista-lancamentos";
import { casaBusca } from "@/lib/texto-busca";
import { useAppUI } from "@/lib/ui-context";
import { useAutoriaDoCofre } from "@/lib/use-autoria-cofre";
import { useFormasPagamento } from "@/lib/formas-pagamento-store";
import { definirMaxLancamentos, maiorValor, useModoValor, usePreferenciasCofre, type ModoValor } from "@/lib/exibicao-valores";
import { ValorComIndicador } from "./nexus/IndicadorValor";
import { VaultEmptyState } from "./VaultEmptyState";
import { SeletorEcos } from "@/components/common/SeletorEcos";
import { FiltroCategoriasMenu } from "./FiltroCategoriasMenu";
import { CategoriasSheet, alternarCategoriaSel } from "./CategoriasSheet";
import { OrdemChips } from "./OrdemChips";
import { SegmentedSlide } from "@/components/common/SegmentedSlide";
import type { Periodo } from "./types";
import type { Filtro } from "./VaultDashboard";
import { PeriodPicker } from "./nexus/PeriodPicker";
import type { Period } from "./nexus/period";
import { BotaoAnexos } from "./comprovantes/BotaoAnexos";
import { CategoriaIcone } from "./VaultCategories";
import { SEM_CATEGORIA_ID as SEM_CATEGORIA } from "./SeletorCategoriaLateral";
import { caminhoCompleto } from "@/lib/categorias-hierarquia";
import { CaixaEcos } from "./CaixaEcos";
import { AvatarAutor } from "./AvatarAutor";
import { useConfirmar } from "@/components/common/useConfirmar";

/** Histórico: os lançamentos agrupados por dia, como no celular (onde é a única vista). */
type Visualizacao = "lista" | "tabela" | "historico";
type Tipo = "todos" | "entrada" | "saida";
type Status = "todos" | "efetivada" | "pendente";
type Origem = "todas" | "recorrente" | "pontual";
type Ordem = "data" | "descricao" | "pagador" | "categoria" | "pagamento" | "valor";
type Gesto = Pick<MouseEvent | KeyboardEvent, "shiftKey" | "ctrlKey" | "metaKey">;

const LIMITE_SELECAO = 1000;
/** Segurar o dedo numa linha por este tempo (toque) começa a seleção: no celular não há "passar o mouse". */
const TEMPO_TOQUE_LONGO_MS = 450;
/** Aba escondida (o desktop mantém as inativas montadas com `hidden`) ou sem exibição: o atalho de teclado não é dela. */
function estaVisivel(el: HTMLElement): boolean {
  if (el.closest("[hidden]")) return false;
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : true;
}
const CHAVE_VISTA = "ecos:cofre:lancamentos-vista";
const CHAVES_ORDEM: Ordem[] = ["data", "descricao", "pagador", "categoria", "pagamento", "valor"];
const ROTULO_ORDEM: Record<Ordem, string> = { data: "Data", descricao: "Descrição", pagador: "Pagador", categoria: "Categoria", pagamento: "Pagamento", valor: "Valor" };
interface Vista { view: Visualizacao; ordem: { chave: Ordem; dir: 1 | -1 }; tipo: Tipo; status: Status; origem: Origem; categorias: string[] }
/** A vista (lista/tabela, ordem e filtros) é lembrada neste aparelho: editar um lançamento não pode devolver tudo ao padrão. */
function lerVista(): Partial<Vista> {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE_VISTA) ?? "{}") as Partial<Vista>;
    const ok: Partial<Vista> = {};
    if (v.view === "lista" || v.view === "tabela" || v.view === "historico") ok.view = v.view;
    if (v.ordem && CHAVES_ORDEM.includes(v.ordem.chave) && (v.ordem.dir === 1 || v.ordem.dir === -1)) ok.ordem = v.ordem;
    if (v.tipo === "todos" || v.tipo === "entrada" || v.tipo === "saida") ok.tipo = v.tipo;
    if (v.status === "todos" || v.status === "efetivada" || v.status === "pendente") ok.status = v.status;
    if (v.origem === "todas" || v.origem === "recorrente" || v.origem === "pontual") ok.origem = v.origem;
    if (Array.isArray(v.categorias)) ok.categorias = v.categorias.filter((x): x is string => typeof x === "string");
    return ok;
  } catch { return {}; }
}
const dataBr = (iso: string) => iso.split("-").reverse().join("/");

interface Contexto {
  categorias: Map<string, CategoriaApi>;
  pagadores: Map<string, string>;
  contas: Map<string, ContaApi>;
  /** Nome da forma de pagamento pelo cadastro (cai para o código se não achar; vazio se não há forma). */
  forma: (codigo: string | null | undefined) => string;
  /** Nome de quem lançou; `undefined` fora de Cofre de equipe com mais de uma pessoa. */
  autor?: (id?: string | null) => string | undefined;
  selecionando: boolean;
  selecionados: Set<string>;
  /** Linhas achadas só pelo texto lido do comprovante (e que a busca simples não acharia). */
  viaComprovante: Set<string>;
  clicar: (t: TransacaoApi, e: MouseEvent) => void;
  alternar: (id: string, gesto?: Gesto) => void;
  /** Abre o menu de opções do lançamento (segurar no toque, botão direito no mouse). */
  opcoes: (t: TransacaoApi, x: number, y: number) => void;
  aoAnexar: () => void;
  modoValor: ModoValor;
  /** Maior valor do período atual: o 100% da barra/anel. */
  maxValor: number;
}

export function VaultTransactions({ recarregar, periodo, period, onPeriodChange, filtro, categorias, abrir, atualizar }: {
  recarregar: number;
  periodo: Periodo;
  period: Period;
  onPeriodChange: (p: Period) => void;
  filtro: Filtro;
  categorias: CategoriaApi[];
  abrir: (id: string) => void;
  atualizar: () => void;
}) {
  const { abrirCaptura, abrirBusca } = useAppUI();
  const { confirmar, dialogo } = useConfirmar();
  const [menuDe, setMenuDe] = useState<{ t: TransacaoApi; x: number; y: number } | null>(null);
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const [catsAberto, setCatsAberto] = useState(false);
  const autoria = useAutoriaDoCofre();
  const formas = useFormasPagamento();
  const secao = useRef<HTMLElement>(null);
  const [rows, setRows] = useState<TransacaoApi[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selecionados, setSelecionados] = useState<string[]>([]);
  const [erro, setErro] = useState("");
  const [feedback, setFeedback] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [bloqueio, setBloqueio] = useState<BloqueioPendente | null>(null);
  const [editando, setEditando] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [versao, setVersao] = useState(0);
  const [pagadores, setPagadores] = useState<Map<string, string>>(new Map());
  const [consulta, setConsulta] = useState("");
  const [achados, setAchados] = useState<{ q: string; ids: Map<string, boolean> } | null>(null);
  const [vistaInicial] = useState(lerVista);
  const [tipo, setTipo] = useState<Tipo>(filtro.tipo ?? vistaInicial.tipo ?? "todos");
  const [status, setStatus] = useState<Status>(vistaInicial.status ?? "todos");
  const [origem, setOrigem] = useState<Origem>(vistaInicial.origem ?? "todas");
  const [catsSel, setCatsSel] = useState<Set<string>>(() => new Set(vistaInicial.categorias ?? []));
  const [contas, setContas] = useState<Map<string, ContaApi>>(new Map());
  const [colunasVisiveis, setColunasVisiveis] = useState<Set<string>>(lerColunasVisiveis);
  const [view, setView] = useState<Visualizacao>(vistaInicial.view ?? "lista");
  // No celular só existe o Histórico (cartões por dia); Lista e Tabela ficam para telas largas.
  const movel = useMovel();
  const modo: Visualizacao = movel ? "historico" : view;
  const [ordem, setOrdem] = useState<{ chave: Ordem; dir: 1 | -1 }>(vistaInicial.ordem ?? { chave: "data", dir: -1 });
  useEffect(() => {
    try { localStorage.setItem(CHAVE_VISTA, JSON.stringify({ view, ordem, tipo: filtro.tipo ? vistaInicial.tipo ?? "todos" : tipo, status, origem, categorias: [...catsSel] })); } catch { /* vale só nesta sessão */ }
  }, [view, ordem, tipo, status, origem, catsSel, filtro.tipo, vistaInicial.tipo]);
  const ancora = useRef<string | null>(null);
  const categoriasPorId = useMemo(() => new Map(categorias.map((c) => [c.id, c])), [categorias]);
  const params = { ...periodo, tipo: filtro.tipo, limit: 100, ...(filtro.categoria === null ? { sem_categoria: true } : filtro.categoria ? { categoria_id: filtro.categoria, ...(filtro.comSubcategorias ? { com_subcategorias: true } : {}) } : {}), ...(filtro.pagamento === null ? { sem_pagamento: true } : filtro.pagamento ? { forma_pagamento: filtro.pagamento } : {}), ...(filtro.data_de ? { data_de: filtro.data_de } : {}), ...(filtro.data_ate ? { data_ate: filtro.data_ate } : {}) };
  const chave = JSON.stringify(params);

  // Carga da lista. Trocar período/filtro esvazia e mostra "Carregando"; já recarregar depois de concluir, anexar ou
  // editar algo troca os dados no lugar, SEM esvaziar a lista: senão a página encolhe por um instante e a rolagem
  // volta para o topo. Na recarga, busca tantas páginas quantas já estavam na tela.
  const chaveAnterior = useRef<string | null>(null);
  const tamanhoAtual = useRef(0);
  tamanhoAtual.current = rows.length;
  useEffect(() => {
    let vivo = true;
    const mudouFiltro = chaveAnterior.current !== chave;
    chaveAnterior.current = chave;
    if (mudouFiltro) { setCarregando(true); setRows([]); setSelecionados([]); setCursor(null); ancora.current = null; }
    setErro("");
    const queroAo = mudouFiltro ? 0 : tamanhoAtual.current;
    (async () => {
      try {
        let itens: TransacaoApi[] = [];
        let proximo: string | null = null;
        for (let pagina = 0; pagina < 20; pagina++) {
          const r = await vault.transacoes.listar({ ...JSON.parse(chave), ...(proximo ? { cursor: proximo } : {}) });
          itens = [...itens, ...r.items];
          proximo = r.next_cursor;
          if (!proximo || itens.length >= queroAo) break;
        }
        if (!vivo) return;
        setRows(itens);
        setCursor(proximo);
        const ids = new Set(itens.map((t) => t.id));
        setSelecionados((s) => (mudouFiltro ? [] : s.filter((id) => ids.has(id))));
      } catch (e) {
        if (vivo) setErro((e as Error).message);
      } finally {
        if (vivo) setCarregando(false);
      }
    })();
    return () => { vivo = false; };
  }, [chave, versao, recarregar]);

  // Ocorrências de recorrência ainda sem lançamento (as futuras): entram na lista como "previstas", só para consulta.
  const [previstas, setPrevistas] = useState<TransacaoApi[]>([]);
  const deFuturas = filtro.data_de ?? periodo.data_de, ateFuturas = filtro.data_ate ?? periodo.data_ate;
  useEffect(() => {
    let vivo = true;
    Promise.all([financeiro.recorrencias(), financeiro.ocorrenciasDoPeriodo({ data_de: deFuturas, data_ate: ateFuturas })]).then(([regras, ocorrencias]) => {
      if (!vivo) return;
      const porId = new Map(regras.map((r) => [r.id, r]));
      const agora = new Date().toISOString();
      setPrevistas(ocorrencias.flatMap((o): TransacaoApi[] => {
        const r = porId.get(o.recorrencia_id);
        if (!r || o.transacao_id) return [];
        return [{
          id: `${PREFIXO_PREVISTA}${o.recorrencia_id}:${o.data}`, tipo: r.tipo, valor_centavos: o.valor_centavos, moeda: "BRL", data: o.data, descricao: r.descricao,
          categoria_id: r.categoria_id, conta_id: r.conta_id, beneficiario_id: r.beneficiario_id, forma_pagamento: r.forma_pagamento, status: "pendente",
          observacoes: r.observacoes, origem: "recorrencia_prevista", espaco: r.espaco, criado_em: agora, atualizado_em: agora, transacao_recorrente_id: r.id, data_ocorrencia: o.data,
        }];
      }));
    }).catch(() => { if (vivo) setPrevistas([]); });
    return () => { vivo = false; };
  }, [deFuturas, ateFuturas, versao, recarregar]);

  // Quem pagou/recebeu: o nome vem do cadastro de pagadores.
  useEffect(() => {
    let vivo = true;
    vault.beneficiarios.listar().then((lista) => { if (vivo) setPagadores(new Map(lista.map((b) => [b.id, b.nome]))); }).catch(() => undefined);
    vault.contas.listar().then((lista) => { if (vivo) setContas(new Map(lista.map((c) => [c.id, c]))); }).catch(() => undefined);
    return () => { vivo = false; };
  }, [recarregar, versao]);

  // Pesquisa tolerante feita pelo Cofre (erro de digitação, texto lido dos comprovantes). O filtro simples abaixo
  // responde na hora; este soma os resultados que ele não acharia, um instante depois.
  const q = consulta.trim();
  useEffect(() => {
    if (!q) { setAchados(null); return; }
    let vivo = true;
    const espera = window.setTimeout(() => {
      vault.busca(q, { data_de: periodo.data_de, data_ate: periodo.data_ate })
        .then((r) => { if (vivo) setAchados({ q, ids: new Map(r.items.map((i) => [i.id, i.so_no_anexo])) }); })
        .catch(() => { if (vivo) setAchados({ q, ids: new Map() }); });
    }, 250);
    return () => { vivo = false; window.clearTimeout(espera); };
  }, [q, periodo.data_de, periodo.data_ate, recarregar, versao]);
  const buscando = !!q && achados?.q !== q;

  const textoDe = (t: TransacaoApi) => {
    const centavos = t.valor_centavos;
    return [t.descricao, t.observacoes, categoriasPorId.get(t.categoria_id ?? "")?.nome, pagadores.get(t.beneficiario_id ?? ""), formas.rotulo(t.forma_pagamento),
      `${Math.floor(centavos / 100)},${String(centavos % 100).padStart(2, "0")}`, t.data, dataBr(t.data)].join(" ");
  };

  const { exibidas, viaComprovante } = useMemo(() => {
    const collator = new Intl.Collator("pt-BR");
    const via = new Set<string>();
    const previstasDoFiltro = previstas.filter((t) => (filtro.categoria === undefined || (t.categoria_id ?? null) === filtro.categoria || (!!filtro.comSubcategorias && !!filtro.categoria && categoriasPorId.get(t.categoria_id ?? "")?.pai_id === filtro.categoria)) && (filtro.pagamento === undefined || (t.forma_pagamento ?? null) === filtro.pagamento) && (!filtro.tipo || t.tipo === filtro.tipo));
    let lista = [...rows, ...previstasDoFiltro].filter((t) => (tipo === "todos" || t.tipo === tipo) && (status === "todos" || t.status === status) && (origem === "todas" || (origem === "recorrente") === !!t.transacao_recorrente_id) && (catsSel.size === 0 || catsSel.has(t.categoria_id ?? SEM_CATEGORIA)));
    if (q) {
      const ids = achados?.q === q ? achados.ids : null;
      lista = lista.filter((t) => {
        if (casaBusca(q, textoDe(t))) return true;
        if (!ids?.has(t.id)) return false;
        if (ids.get(t.id)) via.add(t.id);
        return true;
      });
    }
    const texto = (t: TransacaoApi) => ordem.chave === "categoria" ? categoriasPorId.get(t.categoria_id ?? "")?.nome ?? ""
      : ordem.chave === "pagador" ? pagadores.get(t.beneficiario_id ?? "") ?? ""
      : ordem.chave === "pagamento" ? formas.rotulo(t.forma_pagamento)
      : ordem.chave === "descricao" ? t.descricao : t.data;
    const ordenadas = [...lista].sort((a, b) => ordem.dir * (ordem.chave === "valor" ? a.valor_centavos - b.valor_centavos : collator.compare(texto(a), texto(b))));
    return { exibidas: ordenadas, viaComprovante: via };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, previstas, filtro, tipo, status, origem, catsSel, q, achados, ordem, categoriasPorId, pagadores]);

  // Dias futuros de recorrência são selecionáveis (só na tela, para somar e exportar), mas não existem no banco.
  const idsVisiveis = useMemo(() => exibidas.map((t) => t.id), [exibidas]);
  const idsReais = useMemo(() => idsVisiveis.filter((id) => !ehPrevista(id)), [idsVisiveis]);
  useEffect(() => {
    let pagar = 0, receber = 0;
    for (const t of exibidas) if (t.status === "pendente") { if (t.tipo === "saida") pagar += t.valor_centavos; else receber += t.valor_centavos; }
    publicarListaDeLancamentos(idsReais, { pagar, receber });
  }, [idsReais, exibidas]);
  const marcados = useMemo(() => new Set(selecionados), [selecionados]);
  const temFuturo = selecionados.some(ehPrevista);

  async function mais() {
    if (!cursor) return;
    setOcupado(true);
    const chaveDoPedido = chave;
    try {
      const r = await vault.transacoes.listar({ ...params, cursor });
      // O período ou o filtro mudou enquanto a página vinha: ela é da lista antiga e não entra na nova.
      if (chaveAnterior.current !== chaveDoPedido) return;
      setRows((old) => [...old, ...r.items]);
      setCursor(r.next_cursor);
    } catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
  }

  async function editarEmBloco(m: Mudancas) {
    const alvos = rows.filter((t) => marcados.has(t.id));
    setOcupado(true);
    setErro("");
    setFeedback("");
    let feitas = 0;
    const falhas: string[] = [];
    const comFalha: string[] = [];
    try {
    for (const t of alvos) {
      try {
        await vault.transacoes.atualizar(t.id, {
          tipo: t.tipo, valor_centavos: m.valor_centavos ?? t.valor_centavos, data: m.data ?? t.data, descricao: t.descricao,
          categoria_id: m.categoria_id ?? t.categoria_id ?? undefined, conta_id: m.conta_id ?? t.conta_id ?? undefined,
          beneficiario_id: m.beneficiario_id ?? t.beneficiario_id ?? undefined, forma_pagamento: m.forma_pagamento ?? t.forma_pagamento ?? undefined,
          status: t.status, observacoes: t.observacoes ?? undefined,
        });
        feitas++;
      } catch (e) { falhas.push(`${t.descricao}: ${(e as Error).message}`); comFalha.push(t.id); }
    }
    if (falhas.length) setErro(falhas.join("; "));
    if (feitas) setFeedback(`${feitas} lançamento${feitas > 1 ? "s" : ""} editado${feitas > 1 ? "s" : ""}.`);
    // Com falha, o painel fica aberto e só os que não foram editados continuam marcados, para tentar de novo sem refazer tudo.
    if (comFalha.length) setSelecionados(comFalha);
    else { setEditando(false); sairDaSelecao(); }
    if (feitas) { setVersao((v) => v + 1); atualizar(); }
    } finally { setOcupado(false); }
  }

  /** Abre o diálogo de impressão do sistema com os selecionados; ali se escolhe "Salvar como PDF". */
  function exportarPdf() {
    const alvos = exibidas.filter((t) => marcados.has(t.id));
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const COR = { efetivada: "#15803d", vencendo: "#c2410c", atrasada: "#b91c1c", prevista: "#475569" };
    let entradas = 0, saidas = 0;
    for (const t of alvos) { if (t.tipo === "entrada") entradas += t.valor_centavos; else saidas += t.valor_centavos; }
    const linhas = alvos.map((t) => {
      const sit = situacaoDe(t);
      const cor = t.status === "efetivada" ? COR.efetivada : sit.prazo ? COR[sit.prazo] : COR.prevista;
      return `<tr><td class="n">${dataBr(t.data)}</td><td><b>${esc(t.descricao)}</b>${t.transacao_recorrente_id ? ' <i>recorrente</i>' : ""}<small>${esc(pagadores.get(t.beneficiario_id ?? "") ?? "Sem pagador")}</small></td><td>${esc(categoriasPorId.get(t.categoria_id ?? "")?.nome ?? "Sem categoria")}</td><td>${esc(contas.get(t.conta_id ?? "")?.nome ?? "—")}</td><td>${esc(formas.rotulo(t.forma_pagamento) || "—")}</td><td><span class="st" style="color:${cor};border-color:${cor}">${sit.rotulo}</span></td><td class="v ${t.tipo}">${t.tipo === "entrada" ? "+" : "−"}${esc(formatMoeda(t.valor_centavos))}</td></tr>`;
    }).join("");
    const de = alvos.reduce((m, t) => t.data < m ? t.data : m, alvos[0]?.data ?? ""), ate = alvos.reduce((m, t) => t.data > m ? t.data : m, alvos[0]?.data ?? "");
    const css = `@page{size:A4 landscape;margin:0}*{box-sizing:border-box}body{margin:0;padding:14mm 14mm 12mm;font:11px/1.35 "Segoe UI",system-ui,sans-serif;color:#0f172a;-webkit-print-color-adjust:exact;print-color-adjust:exact}
header{display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:12px;border-bottom:2px solid #0f172a}header p{margin:0 0 2px;font-size:9px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#64748b}h1{margin:0;font-size:22px;letter-spacing:-.01em}header span{color:#64748b;font-size:10px;text-align:right}
.resumo{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.resumo div{padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc}.resumo small{display:block;color:#64748b;font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.resumo b{display:block;margin-top:3px;font-size:16px;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse}th{padding:7px 8px;border-bottom:1px solid #0f172a;color:#475569;font-size:9px;font-weight:700;letter-spacing:.08em;text-align:left;text-transform:uppercase}td{padding:7px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}tr{break-inside:avoid}tbody tr:nth-child(even) td{background:#f8fafc}thead{display:table-header-group}
td small{display:block;margin-top:1px;color:#64748b;font-size:10px}td i{margin-left:4px;padding:1px 5px;border:1px solid #93c5fd;border-radius:99px;color:#1d4ed8;font-size:8px;font-style:normal;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.n,.v{white-space:nowrap;font-variant-numeric:tabular-nums}th.v,td.v{text-align:right}.v{font-weight:700}.v.entrada{color:#15803d}.v.saida{color:#b91c1c}
.st{display:inline-block;padding:1px 7px;border:1px solid;border-radius:99px;font-size:9px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}footer{margin-top:12px;color:#94a3b8;font-size:9px;text-align:right}`;
    const nomePdf = `Ecos-${sequenciaExportacao()}`;
    const html = `<!doctype html><meta charset="utf-8"><title>${nomePdf}</title><style>${css}</style>
<header><div><p>Ecos · Cofre</p><h1>Transações</h1></div><span>${de ? `${dataBr(de)} a ${dataBr(ate)}<br>` : ""}Gerado em ${new Date().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span></header>
<section class="resumo"><div><small>Lançamentos</small><b>${alvos.length}</b></div><div><small>Movimentação</small><b>${esc(formatMoeda(entradas + saidas))}</b></div><div><small>Entradas</small><b style="color:#15803d">+${esc(formatMoeda(entradas))}</b></div><div><small>Saídas</small><b style="color:#b91c1c">−${esc(formatMoeda(saidas))}</b></div></section>
<table><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Conta</th><th>Pagamento</th><th>Status</th><th class="v">Valor</th></tr></thead><tbody>${linhas}</tbody></table><footer>Ecos · ${alvos.length} lançamento${alvos.length === 1 ? "" : "s"}</footer>`;
    const quadro = document.createElement("iframe");
    quadro.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
    document.body.appendChild(quadro);
    const doc = quadro.contentWindow?.document;
    if (!doc || !quadro.contentWindow) { quadro.remove(); setErro("Não foi possível preparar o PDF."); return; }
    doc.open(); doc.write(html); doc.close();
    const tituloOriginal = document.title;
    quadro.contentWindow.onafterprint = () => { document.title = tituloOriginal; quadro.remove(); };
    document.title = nomePdf;
    window.setTimeout(() => { quadro.contentWindow?.focus(); quadro.contentWindow?.print(); }, 100);
  }

  /** Ação nos selecionados ou, vinda do menu de um lançamento, só nele (`alvo`). */
  async function lote(acao: "efetivar" | "previsto" | "excluir", alvo?: string[]) {
    const ids = alvo ?? selecionados;
    if (acao === "excluir" && !(await confirmar({ title: `Excluir ${ids.length} ${ids.length === 1 ? "lançamento" : "lançamentos"}?`, description: "Os lançamentos são apagados do Cofre. Não vão para a Lixeira.", confirmLabel: "Excluir" }))) return;
    setOcupado(true);
    setErro("");
    setFeedback("");
    try {
      const r = await financeiro.lote(ids, acao);
      // O servidor numera pela posição em `ids` (1 = primeiro); aqui vira descrição e data do lançamento.
      const nomeDe = (linha: number) => {
        const t = exibidas.find((x) => x.id === ids[linha - 1]);
        return t ? `“${t.descricao || "Sem descrição"}” (${t.data.split("-").reverse().join("/")})` : "Um lançamento";
      };
      const feito = { efetivar: ["efetivado", "efetivados"], previsto: ["marcado como previsto", "marcados como previstos"], excluir: ["excluído", "excluídos"] }[acao];
      const resumo = r.aplicadas > 0 ? `${r.aplicadas} ${r.aplicadas === 1 ? `lançamento ${feito[0]}` : `lançamentos ${feito[1]}`}.` : "";
      if (r.erros.length) setErro([resumo, ...r.erros.map((e) => `${nomeDe(e.linha)}: ${e.erro}`)].filter(Boolean).join(" "));
      else setFeedback(resumo);
      if (!alvo) sairDaSelecao();
      setVersao((v) => v + 1);
      atualizar();
    } catch (e) {
      // Recebimento de mensalidade com reajuste sem decisão: o diálogo resolve o ciclo e repete a ação.
      const b = acao === "efetivar" ? bloqueioDeMensalidade(e) : null;
      if (b) setBloqueio({ ...b, repetir: () => lote(acao, alvo) });
      else setErro((e as Error).message);
    } finally { setOcupado(false); }
  }

  const saldoSelecionado = useMemo(() => exibidas.reduce((s, t) => marcados.has(t.id) ? s + (t.tipo === "entrada" ? t.valor_centavos : -t.valor_centavos) : s, 0), [exibidas, marcados]);
  const aoAnexar = () => { setVersao((v) => v + 1); atualizar(); };

  function sairDaSelecao() { setSelecionados([]); ancora.current = null; }

  /** Marca/desmarca uma linha. Com Shift, seleciona a faixa entre a última marcada e esta (Ctrl+Shift soma à seleção). */
  function alternar(id: string, gesto?: Gesto) {
    const de = ancora.current ? idsVisiveis.indexOf(ancora.current) : -1;
    if (gesto?.shiftKey && de >= 0) {
      const ate = idsVisiveis.indexOf(id);
      const faixa = idsVisiveis.slice(Math.min(de, ate), Math.max(de, ate) + 1);
      setSelecionados((s) => [...new Set(gesto.ctrlKey || gesto.metaKey ? [...s, ...faixa] : faixa)].slice(0, LIMITE_SELECAO));
      return;
    }
    ancora.current = id;
    setSelecionados((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(0, LIMITE_SELECAO));
  }

  /** Clique na linha: abre o lançamento, a menos que a pessoa esteja selecionando (modo seleção, Ctrl ou Shift). */
  function clicar(t: TransacaoApi, e: MouseEvent) {
    if (e.shiftKey || e.ctrlKey || e.metaKey || selecionados.length > 0) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      alternar(t.id, e);
      return;
    }
    // Ocorrência futura que ainda não virou lançamento: cria o lançamento previsto daquele dia e abre. A edição vale só para ele.
    if (ehPrevista(t.id) && t.transacao_recorrente_id) { void abrirOcorrencia(t); return; }
    abrir(t.id);
  }

  async function abrirOcorrencia(t: TransacaoApi) {
    if (ocupado) return;
    setOcupado(true);
    setErro("");
    try {
      const { transacao_id } = await financeiro.concluir(t.transacao_recorrente_id!, t.data_ocorrencia ?? t.data, t.data, { confirmar: false });
      setVersao((v) => v + 1);
      atualizar();
      abrir(transacao_id);
    } catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
  }

  // Ctrl+A seleciona tudo o que está na lista; Esc sai da seleção. Ignora quando a pessoa digita, quando há uma janela
  // aberta por cima e quando o Cofre não está à vista (o desktop mantém abas escondidas montadas).
  useEffect(() => {
    const aoTeclar = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (!secao.current || !estaVisivel(secao.current)) return;
      const alvo = e.target as HTMLElement | null;
      const digitando = !!alvo && (alvo.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(alvo.tagName));
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (digitando || idsVisiveis.length === 0) return;
        e.preventDefault();
        setSelecionados(idsVisiveis.slice(0, LIMITE_SELECAO));
      } else if (e.key === "Escape" && selecionados.length > 0) {
        e.preventDefault();
        sairDaSelecao();
      }
    };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [idsVisiveis, selecionados.length]);

  const modoValor = useModoValor("lancamentos");
  // O "100%" da barra/anel é o maior lançamento do período selecionado (antes dos filtros da lista).
  const maxValor = useMemo(() => maiorValor([...rows, ...previstas].map((t) => t.valor_centavos)), [rows, previstas]);
  useEffect(() => { definirMaxLancamentos(maxValor); }, [maxValor]);
  const ordenar = (chaveOrdem: Ordem) => setOrdem((o) => o.chave === chaveOrdem ? { chave: chaveOrdem, dir: o.dir === 1 ? -1 : 1 } : { chave: chaveOrdem, dir: 1 });
  const contexto: Contexto = {
    categorias: categoriasPorId, pagadores, contas, forma: formas.rotulo, autor: autoria.ativo ? autoria.nomeDe : undefined,
    selecionando: selecionados.length > 0, selecionados: marcados, viaComprovante, clicar, alternar, aoAnexar,
    opcoes: (t, x, y) => setMenuDe({ t, x, y }),
    modoValor, maxValor,
  };

  const filtrosAtivos = (tipo !== "todos" ? 1 : 0) + (status !== "todos" ? 1 : 0) + (origem !== "todas" ? 1 : 0) + (catsSel.size > 0 ? 1 : 0);
  const limparFiltros = () => { setTipo(filtro.tipo ?? "todos"); setStatus("todos"); setOrigem("todas"); setCatsSel(new Set()); };
  // Categorias que aparecem direto no popup do celular: as marcadas primeiro, depois as mais usadas na lista.
  const catsRapidas = useMemo(() => {
    const cont = new Map<string, number>();
    for (const r of rows) if (r.categoria_id) cont.set(r.categoria_id, (cont.get(r.categoria_id) ?? 0) + 1);
    const ids = [...new Set([...catsSel, ...[...cont.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)])];
    return ids.map((id) => categoriasPorId.get(id)).filter((c): c is CategoriaApi => !!c).slice(0, 6);
  }, [rows, catsSel, categoriasPorId]);
  const filtrosMovel = (
    <div className="cofre-filtros-movel">
      <section>
        <h3>Ordenar por</h3>
        <div className="cofre-ord-linha">
          <OrdemChips ariaLabel="Ordenar por" valor={ordem.chave} aoMudar={(k) => setOrdem((o) => ({ ...o, chave: k }))} opcoes={CHAVES_ORDEM.map((k) => ({ valor: k, rotulo: ROTULO_ORDEM[k] }))} />
          <button type="button" className="cofre-ord-dir" aria-label={ordem.dir === 1 ? "Ordem crescente" : "Ordem decrescente"} onClick={() => setOrdem((o) => ({ ...o, dir: o.dir === 1 ? -1 : 1 }))}><ArrowUp size={16} className="cofre-sort-dir" data-desc={ordem.dir !== 1 || undefined} /></button>
        </div>
      </section>
      <section>
        <h3>Tipo</h3>
        <SegmentedSlide ariaLabel="Tipo" tamanho="lg" className="ecos-capture-slide" value={tipo} onChange={setTipo} opcoes={[
          { value: "todos", label: "Todas", cor: "ecos-text-secondary" }, { value: "entrada", label: "Receitas", cor: "ecos-success" }, { value: "saida", label: "Despesas", cor: "ecos-error" }]} />
      </section>
      <section>
        <h3>Situação</h3>
        <SegmentedSlide ariaLabel="Situação" tamanho="lg" className="ecos-capture-slide" value={status} onChange={setStatus} opcoes={[
          { value: "todos", label: "Todas", cor: "ecos-text-secondary" }, { value: "efetivada", label: "Efetivadas", cor: "ecos-success" }, { value: "pendente", label: "Previstas", cor: "ecos-warning" }]} />
      </section>
      <section>
        <h3>Origem</h3>
        <SegmentedSlide ariaLabel="Origem" tamanho="lg" className="ecos-capture-slide" value={origem} onChange={setOrigem} opcoes={[
          { value: "todas", label: "Todas", cor: "ecos-text-secondary" }, { value: "recorrente", label: "Recorrentes", cor: "ecos-violet" }, { value: "pontual", label: "Pontuais", cor: "ecos-cyan" }]} />
      </section>
      <section>
        <h3>Categorias{catsSel.size > 0 && <small>{catsSel.size}</small>}</h3>
        <div className="cofre-cats-rapidas">
          {catsRapidas.map((c) => <button key={c.id} type="button" aria-pressed={catsSel.has(c.id)} onClick={() => setCatsSel((s) => alternarCategoriaSel(s, c, categorias))}><CategoriaIcone categoria={c} tamanho={13} className="cofre-cats-icon sm" />{c.nome}</button>)}
          <button type="button" className="cofre-cats-todas" onClick={() => setCatsAberto(true)}><Tag size={14} />{categorias.length > catsRapidas.length ? "Ver todas" : "Escolher"}</button>
        </div>
      </section>
    </div>
  );
  const toolbar = (
  <div className="cofre-transactions-toolbar">
    <div className="cofre-filter-group">
      <FiltroChip ativo={tipo === "todos"} onClick={() => setTipo("todos")} icone={<Grid2X2 size={14} />}>Todas</FiltroChip>
      <FiltroChip ativo={tipo === "entrada"} onClick={() => setTipo("entrada")} icone={<ArrowUp size={14} />}>Apenas receitas</FiltroChip>
      <FiltroChip ativo={tipo === "saida"} onClick={() => setTipo("saida")} icone={<ArrowDown size={14} />}>Apenas despesas</FiltroChip>
      <span className="cofre-filter-divider" />
      <FiltroChip ativo={status === "efetivada"} onClick={() => setStatus(status === "efetivada" ? "todos" : "efetivada")} icone={<Check size={14} />}>Efetivadas</FiltroChip>
      <FiltroChip ativo={status === "pendente"} onClick={() => setStatus(status === "pendente" ? "todos" : "pendente")} icone={<Check size={14} />}>Previstas</FiltroChip>
      <span className="cofre-filter-divider" />
      <FiltroChip ativo={origem === "recorrente"} onClick={() => setOrigem(origem === "recorrente" ? "todas" : "recorrente")} icone={<Repeat size={14} />}>Recorrentes</FiltroChip>
      <FiltroChip ativo={origem === "pontual"} onClick={() => setOrigem(origem === "pontual" ? "todas" : "pontual")} icone={<Check size={14} />}>Pontuais</FiltroChip>
      <span className="cofre-filter-divider" />
      <MenuCategorias categorias={categorias} selecionadas={catsSel} aoMudar={setCatsSel} />
    </div>
    <div className="cofre-view-controls">
      {modo === "lista" && <div className="cofre-sort" role="group" aria-label="Ordenar lista">
        <MenuOrdenar valor={ordem.chave} aoMudar={(chave) => setOrdem((o) => ({ ...o, chave }))} />
        <button type="button" aria-label={ordem.dir === 1 ? "Ordem crescente" : "Ordem decrescente"} title={ordem.dir === 1 ? "Crescente" : "Decrescente"} onClick={() => setOrdem((o) => ({ ...o, dir: o.dir === 1 ? -1 : 1 }))}><ArrowUp size={14} className="cofre-sort-dir" data-desc={ordem.dir !== 1 || undefined} /></button>
      </div>}
      {!movel && <div className="cofre-view-toggle"><button aria-pressed={view === "lista"} onClick={() => setView("lista")}><List size={14} />Lista</button><button aria-pressed={view === "tabela"} onClick={() => setView("tabela")}><Table2 size={14} />Tabela</button><button aria-pressed={view === "historico"} onClick={() => setView("historico")}><History size={14} />Histórico</button></div>}
      {modo === "tabela" && <MenuColunas visiveis={colunasVisiveis} autor={!!contexto.autor} aoMudar={(v) => { setColunasVisiveis(v); salvarColunasVisiveis(v); }} />}
    </div>
  </div>
  );

  return <section className="cofre-transactions" ref={secao} data-valor={modoValor}>
    {dialogo}
    {menuDe && <MenuLancamento {...menuDe} fechar={() => setMenuDe(null)} movel={movel}
      abrir={() => { const t = menuDe.t; if (ehPrevista(t.id) && t.transacao_recorrente_id) void abrirOcorrencia(t); else abrir(t.id); }} selecionar={() => alternar(menuDe.t.id)}
      efetivar={ehPrevista(menuDe.t.id) || menuDe.t.status !== "efetivada" ? () => void lote("efetivar", [menuDe.t.id]) : undefined}
      previsto={!ehPrevista(menuDe.t.id) && menuDe.t.status === "efetivada" ? () => void lote("previsto", [menuDe.t.id]) : undefined}
      excluir={ehPrevista(menuDe.t.id) ? undefined : () => void lote("excluir", [menuDe.t.id])} />}
    {movel && <BotaoTopo />}
    <div className="cofre-transactions-top"><h1>Transações</h1><div className="cofre-transactions-actions">
      {movel ? <button type="button" className="cofre-search cofre-search-atalho" onClick={abrirBusca} aria-label="Buscar"><Search size={18} strokeWidth={1.75} /><span>Buscar transação…</span></button> : <label className="cofre-search"><Search size={15} /><input value={consulta} onChange={(e) => setConsulta(e.target.value)} placeholder="Buscar transação…" aria-label="Buscar transação" />{consulta && <button type="button" className="cofre-search-limpar" aria-label="Limpar busca" onClick={() => setConsulta("")}><X size={13} /></button>}</label>}
      <PeriodPicker value={period} onChange={onPeriodChange} />
      {movel && <button type="button" className="cofre-filtros-botao" onClick={() => setFiltrosAbertos(true)} aria-label="Filtros e ordem" data-ativo={filtrosAtivos > 0 || undefined}><SlidersHorizontal size={17} />{filtrosAtivos > 0 && <i>{filtrosAtivos}</i>}</button>}
      <button className="cofre-new-button" onClick={() => abrirCaptura("transacao")}><Plus size={14} />Novo lançamento</button>
    </div></div>
    {movel ? <FiltrosPopup aberto={filtrosAbertos} fechar={() => setFiltrosAbertos(false)} ativos={filtrosAtivos} limpar={limparFiltros}>{filtrosMovel}</FiltrosPopup> : toolbar}
    {movel && <CategoriasSheet aberto={catsAberto} fechar={() => setCatsAberto(false)} categorias={categorias} selecionadas={catsSel} aoMudar={setCatsSel} />}
    {bloqueio && <BloqueioReajuste bloqueio={bloqueio} onClose={() => setBloqueio(null)} />}
    {erro && <p role="alert" className="cofre-transactions-error">{erro}</p>}{feedback && <p role="status" className="cofre-transactions-feedback">{feedback}</p>}
    {selecionados.length > 0 && <div className="cofre-selection-bar">
      <b>{selecionados.length} selecionado{selecionados.length > 1 ? "s" : ""}</b><ContadorSaldo centavos={saldoSelecionado} /><span className="cofre-selection-dica">Esc para sair</span>
      <button disabled={ocupado || temFuturo} title={dicaFuturo} onClick={() => void lote("efetivar")}>Efetivar</button><button disabled={ocupado || temFuturo} title={dicaFuturo} onClick={() => void lote("previsto")}>Previsto</button>
      <button disabled={ocupado || temFuturo} title={dicaFuturo} onClick={() => setEditando(true)}>Editar em bloco</button><button disabled={ocupado} onClick={exportarPdf}>Exportar PDF</button>
      <button className="danger" disabled={ocupado || temFuturo} title={dicaFuturo} onClick={() => void lote("excluir")}><Trash2 size={13} />Excluir</button><button onClick={sairDaSelecao}>Cancelar</button>
    </div>}
    {editando && selecionados.length > 0 && <EdicaoEmBloco total={selecionados.length} pagadores={pagadores} contas={contas} categorias={categorias} formas={formas.ativas} ocupado={ocupado} aoSalvar={(m) => void editarEmBloco(m)} aoCancelar={() => setEditando(false)} />}
    <div className="cofre-transactions-card" data-movel={movel || undefined} data-selecionando={contexto.selecionando || undefined} data-autoria={contexto.autor ? "" : undefined}>
      {carregando ? <VaultEmptyState carregando titulo="Carregando lançamentos…" />
        : !exibidas.length ? (buscando ? <VaultEmptyState carregando titulo="Buscando…" />
          : q ? <VaultEmptyState titulo={`Nada encontrado para “${q}”.`} descricao="Tente outro termo ou ajuste os filtros." />
          : <VaultEmptyState titulo="Nenhum lançamento no período" descricao="Lance receitas, despesas, recorrentes ou parceladas e acompanhe vencimentos e pagamentos." onNovo={() => abrirCaptura("transacao")} />)
        : modo === "historico" ? (movel ? <ListaMovel rows={exibidas} ctx={contexto} porDia={ordem.chave === "data"} bancario={ordem.chave === "data" && ordem.dir === -1} />
          : <div className="cofre-historico"><ListaMovel rows={exibidas} ctx={contexto} porDia={ordem.chave === "data"} bancario={ordem.chave === "data" && ordem.dir === -1} /></div>)
        : modo === "lista" ? <div>{exibidas.map((t) => <Linha key={t.id} t={t} ctx={contexto} />)}</div>
        : <Tabela rows={exibidas} ctx={contexto} ordem={ordem} ordenar={ordenar} visiveis={colunasVisiveis} />}
    </div>
    <div className="cofre-transactions-footer"><span>{exibidas.length} lançamento{exibidas.length === 1 ? "" : "s"}</span><Pendencias lista={exibidas} /><button disabled={ocupado || carregando} onClick={() => setVersao((v) => v + 1)}><RefreshCw size={13} />Atualizar</button>{cursor && <button disabled={ocupado} onClick={() => void mais()}>Carregar mais</button>}</div>
  </section>;
}

function ContadorSaldo({ centavos }: { centavos: number }) {
  const [valor, setValor] = useState(centavos);
  const atual = useRef(centavos);
  useEffect(() => {
    const de = atual.current, ate = centavos;
    if (de === ate) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { atual.current = ate; setValor(ate); return; }
    let raf = 0;
    const ini = performance.now(), dur = 450;
    const passo = (agora: number) => {
      const p = Math.min(1, (agora - ini) / dur), v = Math.round(de + (ate - de) * (1 - Math.pow(1 - p, 3)));
      atual.current = v;
      setValor(v);
      if (p < 1) raf = requestAnimationFrame(passo);
    };
    raf = requestAnimationFrame(passo);
    return () => cancelAnimationFrame(raf);
  }, [centavos]);
  const alvo = centavos > 0 ? "positivo" : centavos < 0 ? "negativo" : "zero";
  return <span className={`cofre-selection-total ${alvo}`} title="Receitas menos despesas dos itens selecionados" aria-live="polite">{valor > 0 ? "+" : ""}{formatMoeda(valor)}</span>;
}

interface Mudancas { beneficiario_id?: string; conta_id?: string; categoria_id?: string; forma_pagamento?: string; valor_centavos?: number; data?: string }

/** Painel de edição em bloco: só os campos preenchidos mudam; os vazios ficam como estão em cada lançamento. */
function EdicaoEmBloco({ total, pagadores, contas, categorias, formas, ocupado, aoSalvar, aoCancelar }: {
  total: number; pagadores: Map<string, string>; contas: Map<string, ContaApi>; categorias: CategoriaApi[]; formas: FormaPagamentoApi[]; ocupado: boolean;
  aoSalvar: (m: Mudancas) => void; aoCancelar: () => void;
}) {
  const [m, setM] = useState({ beneficiario_id: "", conta_id: "", categoria_id: "", forma_pagamento: "", valor: "", data: "" });
  const mudar = (campo: keyof typeof m) => (e: { target: { value: string } }) => setM((o) => ({ ...o, [campo]: e.target.value }));
  // Só o formato brasileiro ("1.234,56"): "1500.00" não vira R$ 150.000,00 aplicado a todos os marcados, fica inválido.
  const lido = m.valor.trim() ? centavosDoCampo(m.valor) : undefined;
  const centavos = lido ?? undefined;
  const valorInvalido = lido === null;
  const vazio = !m.beneficiario_id && !m.conta_id && !m.categoria_id && !m.forma_pagamento && centavos === undefined && !m.data;
  const salvar = () => aoSalvar({
    ...(m.beneficiario_id ? { beneficiario_id: m.beneficiario_id } : {}), ...(m.conta_id ? { conta_id: m.conta_id } : {}),
    ...(m.categoria_id ? { categoria_id: m.categoria_id } : {}), ...(m.forma_pagamento ? { forma_pagamento: m.forma_pagamento } : {}),
    ...(centavos !== undefined ? { valor_centavos: centavos } : {}), ...(m.data ? { data: m.data } : {}),
  });
  const opcoes = (itens: [string, string][]) => [{ valor: "", rotulo: "Manter" }, ...itens.map(([id, nome]) => ({ valor: id, rotulo: nome }))];
  const seletor = (campo: "beneficiario_id" | "conta_id" | "categoria_id" | "forma_pagamento", rotulo: string, itens: [string, string][]) => <SeletorEcos ariaLabel={rotulo} valor={m[campo]} onChange={(valor) => setM((o) => ({ ...o, [campo]: valor }))} opcoes={opcoes(itens)} classe="rounded-lg border border-border bg-surface-1 px-2.5 py-1.5 text-xs text-text-primary hover:bg-surface-2 min-w-28 max-w-48" />;
  return <div className="cofre-selection-bar" role="group" aria-label={`Editar ${total} lançamentos em bloco`} style={{ flexWrap: "wrap", gap: 8 }}>
    <b>Editar {total} em bloco</b>
    <label>Pagador {seletor("beneficiario_id", "Pagador", [...pagadores])}</label>
    <label>Conta {seletor("conta_id", "Conta", [...contas.values()].map((c) => [c.id, c.nome]))}</label>
    <label>Categoria {seletor("categoria_id", "Categoria", categorias.filter((c) => !c.arquivada).map((c) => [c.id, c.nome]))}</label>
    <label>Pagamento {seletor("forma_pagamento", "Pagamento", formas.map((f) => [f.codigo, f.nome]))}</label>
    <label>Valor <input value={m.valor} onChange={mudar("valor")} placeholder="Manter" inputMode="decimal" size={8} aria-invalid={valorInvalido || undefined} /></label>
    <label>Data <input type="date" value={m.data} onChange={mudar("data")} /></label>
    <button disabled={ocupado || vazio || valorInvalido} onClick={salvar}>Aplicar</button><button onClick={aoCancelar}>Cancelar</button>
  </div>;
}

function FiltroChip({ ativo, onClick, icone, children }: { ativo: boolean; onClick: () => void; icone: React.ReactNode; children: React.ReactNode }) {
  return <button className="cofre-filter-chip" aria-pressed={ativo} onClick={onClick}>{icone}{children}</button>;
}

/** Célula do começo da linha: o ícone da categoria, que dá lugar à caixa de seleção (mouse em cima ou modo seleção). */
const PREFIXO_PREVISTA = "rec:";
const ehPrevista = (id: string) => id.startsWith(PREFIXO_PREVISTA);

const dicaFuturo = "A seleção inclui dias futuros de recorrência, que ainda não são lançamentos. Abra-os para criar o lançamento, ou desmarque-os.";

function Inicio({ t, categoria, ctx }: { t: TransacaoApi; categoria?: CategoriaApi; ctx: Contexto }) {
  // Clicar no ícone da categoria (onde a caixa aparece) equivale a Ctrl+clique: marca/desmarca em vez de abrir.
  return <span className="cofre-row-lead" onClick={(e) => { e.stopPropagation(); ctx.alternar(t.id, e); }}>
    <CategoriaIcone categoria={categoria} tamanho={15} className="cofre-cats-icon" />
    {<CaixaEcos marcada={ctx.selecionados.has(t.id)} rotulo={`Selecionar ${t.descricao}`} aoAlternar={(e) => ctx.alternar(t.id, e)} />}
  </span>;
}

function Anexos({ t, ctx }: { t: TransacaoApi; ctx: Contexto }) {
  if (ehPrevista(t.id)) return <span className="cofre-row-anexos" />;
  return <span className="cofre-row-anexos">
    <BotaoAnexos transacaoId={t.id} quantidade={t.anexos ?? 0} descricao={t.descricao} aoMudar={ctx.aoAnexar} />
    <BotaoAnexos transacaoId={t.id} quantidade={t.notas_fiscais ?? 0} descricao={t.descricao} aoMudar={ctx.aoAnexar} tipo="nota_fiscal" />
  </span>;
}

function Autor({ t, ctx, comNome }: { t: TransacaoApi; ctx: Contexto; comNome?: boolean }) {
  return <AvatarAutor id={t.criado_por} nome={ctx.autor?.(t.criado_por)} comNome={comNome} />;
}

function SeloRecorrencia({ t }: { t: TransacaoApi }) {
  return t.transacao_recorrente_id ? <i className="cofre-via-anexo cofre-selo-recorrencia" title="Gerado por uma recorrência. Editar aqui vale só para este dia; para mudar a série, use Recorrências."><Repeat size={9} />Recorrência</i> : null;
}

/** Prevista que chegou na data vira "Vencendo"; que passou da data, "Pendente". */
function situacaoDe(t: TransacaoApi): { prazo: "vencendo" | "atrasada" | null; rotulo: string } {
  const d = new Date();
  const hoje = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const prazo = t.status !== "pendente" || t.data > hoje ? null : t.data === hoje ? "vencendo" : "atrasada";
  return { prazo, rotulo: t.status === "efetivada" ? "Efetivada" : prazo === "vencendo" ? "Vencendo" : prazo === "atrasada" ? "Pendente" : "Prevista" };
}

function Status({ t }: { t: TransacaoApi }) {
  const { prazo, rotulo } = situacaoDe(t);
  const status = <span className={`cofre-status ${t.status}`} data-prazo={prazo ?? undefined}>{rotulo}</span>;
  return t.transacao_recorrente_id ? <span className="cofre-status-grupo"><SeloRecorrencia t={t} />{status}</span> : status;
}

/** Filtros e ordem no celular: cartão sobre a tela desfocada, com entrada e saída animadas. */
function FiltrosPopup({ aberto, fechar, ativos, limpar, children }: { aberto: boolean; fechar: () => void; ativos: number; limpar: () => void; children: ReactNode }) {
  const [montado, setMontado] = useState(false);
  const [saindo, setSaindo] = useState(false);
  useEffect(() => {
    if (aberto) { setMontado(true); setSaindo(false); return; }
    if (!montado) return;
    setSaindo(true);
    const t = window.setTimeout(() => { setMontado(false); setSaindo(false); }, 200);
    return () => window.clearTimeout(t);
  }, [aberto, montado]);
  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") fechar(); };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [aberto, fechar]);
  if (!montado) return null;
  return <div className={`ecos-busca-veu ${saindo ? "ecos-busca-saindo" : "ecos-busca-entrando"}`} role="dialog" aria-modal="true" aria-label="Filtros e ordem" onMouseDown={(e) => { if (e.target === e.currentTarget) fechar(); }}>
    <div className="ecos-busca-painel cofre-filtros-popup mx-auto w-full max-w-xl px-4 pt-[calc(env(safe-area-inset-top)+14px)]">
      <div className="rounded-2xl border border-border/60 bg-surface-1/80 p-4 shadow-nav backdrop-blur-nav">
        <div className="mb-3 flex items-center gap-3"><h2 className="font-display text-[17px] text-text-primary">Filtros</h2>
          {ativos > 0 && <button type="button" onClick={limpar} className="text-sm font-medium text-text-muted">Limpar</button>}
          <button type="button" onClick={fechar} className="ml-auto text-sm font-semibold text-text-primary">Concluir</button></div>
        {children}
      </div>
    </div>
  </div>;
}

/** Botão flutuante para voltar ao topo da lista (celular), que aparece depois de rolar um pouco. */
function BotaoTopo() {
  const [visivel, setVisivel] = useState(false);
  useEffect(() => {
    const f = () => setVisivel(window.scrollY > 500);
    f();
    window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, []);
  return <button type="button" className="cofre-topo" data-visivel={visivel || undefined} aria-label="Voltar ao topo" tabIndex={visivel ? 0 : -1} onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><ArrowUp size={20} strokeWidth={2} /></button>;
}

/** true em telas de celular (até 700px), onde a lista vira cartões. */
function useMovel() {
  const [movel, setMovel] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width:700px)").matches);
  useEffect(() => {
    const q = window.matchMedia("(max-width:700px)");
    const f = () => setMovel(q.matches);
    q.addEventListener("change", f);
    return () => q.removeEventListener("change", f);
  }, []);
  return movel;
}

/** Cor do cartão no celular: efetivada = verde/vermelho (receita/despesa), pendente (venceu ou vence hoje) = amarelo, a vencer = cinza. */
const fmtDiaCurtoCofre = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "numeric", month: "short" });
const fmtDiaCheioCofre = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const fmtDia = (f: Intl.DateTimeFormat, iso: string) => f.format(new Date(`${iso}T12:00:00`)).replace(/\./g, "");
const maiuscula = (t: string) => t[0].toUpperCase() + t.slice(1);

/** Cabeçalho de dia: sempre a data curta ("Qui, 26 de nov"); hoje só ganha destaque no tamanho. */
function cabecalhoDoDia(iso: string): { rotulo: string; sub?: string; hoje: boolean } {
  const [a, m, d] = iso.split("-").map(Number);
  const base = new Date(); base.setHours(0, 0, 0, 0);
  const dias = Math.round((new Date(a, m - 1, d).getTime() - base.getTime()) / 86_400_000);
  const ano = a !== base.getFullYear() ? ` ${a}` : "";
  return { rotulo: maiuscula(fmtDia(fmtDiaCurtoCofre, iso)) + ano, hoje: dias === 0 };
}

/** Lista do celular: cartões, com um divisor por dia quando a ordem é por data. */
const LIMITE_PUXAR = 72;
const hojeISO = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

/**
 * Lista do celular. Por data decrescente ela é "de banco": começa em hoje, as mais antigas ficam embaixo e as futuras
 * ficam escondidas acima — puxar a tela para baixo, a partir do topo, até a seta virar e soltar, mostra as futuras.
 */
function ListaMovel({ rows, ctx, porDia, bancario }: { rows: TransacaoApi[]; ctx: Contexto; porDia: boolean; bancario: boolean }) {
  const [aberto, setAberto] = useState<string | null>(null);
  const [mostrarFuturas, setMostrarFuturas] = useState(false);
  const [puxar, setPuxar] = useState(0);
  const raiz = useRef<HTMLDivElement>(null);
  const grupos = useMemo(() => {
    const out: { data: string; itens: TransacaoApi[] }[] = [];
    for (const t of rows) {
      const g = out[out.length - 1];
      if (g && g.data === t.data) g.itens.push(t); else out.push({ data: t.data, itens: [t] });
    }
    return out;
  }, [rows]);
  const hoje = hojeISO();
  const futuras = useMemo(() => (bancario && porDia ? grupos.filter((g) => g.data > hoje) : []), [grupos, bancario, porDia, hoje]);
  const visiveis = bancario && porDia && !mostrarFuturas ? grupos.filter((g) => g.data <= hoje) : grupos;
  const qtdFuturas = futuras.reduce((n, g) => n + g.itens.length, 0);

  // Fora do modo de banco (ordem crescente), a lista abre no dia de hoje, uma vez por carga.
  const jaPosicionou = useRef(false);
  useEffect(() => {
    if (!porDia || bancario || jaPosicionou.current || !grupos.length) return;
    jaPosicionou.current = true;
    const alvo = grupos.reduce((m, g) => (Math.abs(Date.parse(g.data) - Date.parse(hoje)) < Math.abs(Date.parse(m.data) - Date.parse(hoje)) ? g : m), grupos[0]!);
    if (alvo === grupos[0]) return;
    requestAnimationFrame(() => document.querySelector('[data-dia="' + alvo.data + '"]')?.scrollIntoView({ block: "start" }));
  }, [porDia, bancario, grupos, hoje]);

  // Puxar para baixo a partir do topo: a seta acompanha o dedo, vira ao passar do limite e soltar revela as futuras.
  const gesto = useRef<{ y: number; ativo: boolean } | null>(null);
  const ancora = useRef<{ data: string; topo: number } | null>(null);
  const revelar = () => {
    const primeiro = visiveis[0]?.data;
    const el = primeiro ? document.querySelector('[data-dia="' + primeiro + '"]') : null;
    ancora.current = el && primeiro ? { data: primeiro, topo: el.getBoundingClientRect().top } : null;
    setMostrarFuturas(true);
  };
  useEffect(() => {
    const alvo = raiz.current;
    if (!alvo || !bancario || !futuras.length || mostrarFuturas) return;
    const comecar = (y: number) => { gesto.current = window.scrollY <= 0 ? { y, ativo: false } : null; };
    const mover = (y: number) => {
      const g = gesto.current;
      if (!g) return;
      const dy = y - g.y;
      if (dy > 6 && window.scrollY <= 0) { g.ativo = true; setPuxar(Math.min(dy * 0.55, 130)); } else if (g.ativo && dy <= 6) setPuxar(0);
    };
    const soltar = () => {
      const g = gesto.current; gesto.current = null;
      if (!g?.ativo) return;
      setPuxar((p) => { if (p >= LIMITE_PUXAR) window.setTimeout(revelar, 0); return 0; });
    };
    const ts = (e: TouchEvent) => comecar(e.touches[0]!.clientY);
    const tm = (e: TouchEvent) => mover(e.touches[0]!.clientY);
    const ms = (e: globalThis.MouseEvent) => { if (e.button === 0) comecar(e.clientY); };
    const mm = (e: globalThis.MouseEvent) => { if (e.buttons === 1) mover(e.clientY); };
    document.addEventListener("touchstart", ts, { passive: true }); document.addEventListener("touchmove", tm, { passive: true });
    document.addEventListener("touchend", soltar); document.addEventListener("touchcancel", soltar);
    alvo.addEventListener("mousedown", ms); document.addEventListener("mousemove", mm); document.addEventListener("mouseup", soltar);
    return () => {
      document.removeEventListener("touchstart", ts); document.removeEventListener("touchmove", tm);
      document.removeEventListener("touchend", soltar); document.removeEventListener("touchcancel", soltar);
      alvo.removeEventListener("mousedown", ms); document.removeEventListener("mousemove", mm); document.removeEventListener("mouseup", soltar);
    };
  }, [bancario, futuras.length, mostrarFuturas]); // eslint-disable-line react-hooks/exhaustive-deps
  // Com as futuras inseridas acima, hoje continua onde estava na tela; depois a tela sobe um pouco para mostrar que há mais acima.
  useLayoutEffect(() => {
    const a = ancora.current;
    if (!mostrarFuturas || !a) return;
    ancora.current = null;
    const el = document.querySelector('[data-dia="' + a.data + '"]');
    if (!el) return;
    const adicionou = el.getBoundingClientRect().top - a.topo;
    window.scrollBy(0, adicionou);
    window.scrollBy({ top: -Math.min(adicionou, 280), behavior: "smooth" });
  }, [mostrarFuturas]);
  useEffect(() => { if (!bancario) setMostrarFuturas(false); }, [bancario]);

  if (!porDia) return <div className="cofre-tx-lista-movel">{rows.map((t) => <Linha key={t.id} t={t} ctx={ctx} movel />)}</div>;
  /** Tocar no dia leva a tela até ele (rolagem suave) e abre o resumo do dia. */
  const focar = (data: string) => {
    document.querySelector('[data-dia="' + data + '"]')?.scrollIntoView({ block: "start", behavior: "smooth" });
    setAberto(data);
  };
  const doAberto = grupos.find((g) => g.data === aberto);
  const pronto = puxar >= LIMITE_PUXAR;
  return <div className="cofre-tx-lista-movel" ref={raiz}>
    {bancario && futuras.length > 0 && !mostrarFuturas && <button type="button" className="cofre-futuras-abrir" onClick={revelar} aria-label={"Mostrar " + qtdFuturas + " lançamentos futuros"}><ArrowUp size={15} />Ver futuras · {qtdFuturas}</button>}
    {bancario && futuras.length > 0 && !mostrarFuturas && <div className="cofre-puxar" data-pronto={pronto || undefined} data-puxando={puxar > 0 || undefined} style={{ height: puxar }} aria-hidden={puxar === 0}>
      <ArrowDown size={18} /><span>{pronto ? "Solte para ver as futuras" : "Puxe para ver as futuras"} · {qtdFuturas}</span>
    </div>}
    {bancario && mostrarFuturas && futuras.length > 0 && <button type="button" className="cofre-futuras-fechar" onClick={() => { setMostrarFuturas(false); window.scrollTo({ top: 0, behavior: "smooth" }); }}><ArrowDown size={14} />Ocultar futuras ({qtdFuturas})</button>}
    {visiveis.map((g) => {
      const c = cabecalhoDoDia(g.data);
      return <section key={g.data} className="cofre-tx-dia-grupo" data-dia={g.data} data-futura={g.data > hoje || undefined}>
        <h3 className="cofre-tx-dia" data-hoje={c.hoje || undefined} data-aberto={aberto === g.data || undefined}>
          <button type="button" onClick={() => focar(g.data)} aria-label={"Resumo de " + c.rotulo}><span>{c.rotulo}</span><ChevronDown size={15} aria-hidden /></button>
        </h3>
        {g.itens.map((t) => <Linha key={t.id} t={t} ctx={ctx} movel />)}
      </section>;
    })}
    <ResumoDia grupo={doAberto ? { rotulo: cabecalhoDoDia(doAberto.data).rotulo, itens: doAberto.itens } : null} fechar={() => setAberto(null)} />
  </div>;
}

/** Popup do resumo do dia: sobe com mola por cima da pílula, sem tapar o dia que acabou de ser focado. */
function ResumoDia({ grupo, fechar }: { grupo: { rotulo: string; itens: TransacaoApi[] } | null; fechar: () => void }) {
  const [exibido, setExibido] = useState(grupo);
  const [saindo, setSaindo] = useState(false);
  useEffect(() => {
    if (grupo) { setExibido(grupo); setSaindo(false); return; }
    if (!exibido) return;
    setSaindo(true);
    const t = window.setTimeout(() => { setExibido(null); setSaindo(false); }, 220);
    return () => window.clearTimeout(t);
  }, [grupo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!grupo) return;
    const aoTeclar = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") fechar(); };
    // rolar a lista por conta própria dispensa o resumo: ele é sobre o dia focado
    let fixo = true;
    const aoRolar = () => { if (!fixo) fechar(); };
    const libera = window.setTimeout(() => { fixo = false; }, 900);
    window.addEventListener("keydown", aoTeclar);
    window.addEventListener("scroll", aoRolar, { passive: true });
    return () => { window.clearTimeout(libera); window.removeEventListener("keydown", aoTeclar); window.removeEventListener("scroll", aoRolar); };
  }, [grupo, fechar]);
  if (!exibido) return null;
  let ent = 0, sai = 0;
  for (const t of exibido.itens) { if (t.tipo === "entrada") ent += t.valor_centavos; else sai += t.valor_centavos; }
  const res = ent - sai;
  const efetivadas = exibido.itens.filter((t) => t.status === "efetivada").length;
  return <div className="cofre-resumo-dia" data-saindo={saindo || undefined} role="dialog" aria-label={`Resumo de ${exibido.rotulo}`}>
    <div className="cofre-resumo-topo"><b>{exibido.rotulo}</b><span>{exibido.itens.length} lançamento{exibido.itens.length === 1 ? "" : "s"}{efetivadas < exibido.itens.length ? ` · ${efetivadas} efetivado${efetivadas === 1 ? "" : "s"}` : ""}</span><button type="button" onClick={fechar} aria-label="Fechar resumo"><X size={16} /></button></div>
    <div className="cofre-resumo-grade">
      <div><small>Entradas</small><strong data-t="entrada">{formatMoeda(ent)}</strong></div>
      <div><small>Saídas</small><strong data-t="saida">{formatMoeda(sai)}</strong></div>
      <div><small>Resultado</small><strong data-t={res >= 0 ? "entrada" : "saida"}>{res < 0 ? "−" : ""}{formatMoeda(Math.abs(res))}</strong></div>
    </div>
  </div>;
}

/** Data do cartão: só ontem/hoje/amanhã são relativas; o resto é dd/mm, com o ano apenas quando não é o atual. */
function dataMovel(iso: string): string {
  const [a, m, d] = iso.split("-").map(Number);
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dias = Math.round((new Date(a, m - 1, d).getTime() - hoje.getTime()) / 86_400_000);
  if (dias === 0) return "Hoje";
  if (dias === 1) return "Amanhã";
  if (dias === -1) return "Ontem";
  const dm = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
  return a === hoje.getFullYear() ? dm : `${dm}/${a}`;
}

function tomDe(t: TransacaoApi): "entrada" | "saida" | "pendente" | "futura" {
  if (t.status === "efetivada") return t.tipo === "entrada" ? "entrada" : "saida";
  return situacaoDe(t).prazo ? "pendente" : "futura";
}

function Linha({ t, ctx, movel = false }: { t: TransacaoApi; ctx: Contexto; movel?: boolean }) {
  const categoria = ctx.categorias.get(t.categoria_id ?? "");
  const prefCat = usePreferenciasCofre().categoria;
  const pagador = ctx.pagadores.get(t.beneficiario_id ?? "");
  const marcado = ctx.selecionados.has(t.id);
  // Segurar a linha (toque) abre o menu de opções, que inclui "Selecionar"; no mouse, o botão direito faz o mesmo.
  const toque = useRef<{ timer: number; disparou: boolean } | null>(null);
  const cancelarToque = () => { if (toque.current) window.clearTimeout(toque.current.timer); };
  return <div
    className={`cofre-transaction-list-row ${movel ? "cofre-tx-movel" : ""} ${marcado ? "selected" : ""}`}
    data-tom={movel ? tomDe(t) : undefined}
    data-nome-claro={prefCat.claro.nome ? undefined : "off"} data-nome-escuro={prefCat.escuro.nome ? undefined : "off"} data-cor-claro={prefCat.claro.cor ? undefined : "off"} data-cor-escuro={prefCat.escuro.cor ? undefined : "off"}
    style={categoria ? ({ "--cat-cor": categoria.cor } as CSSProperties) : {}}
    onClick={(e) => { if (toque.current?.disparou) { toque.current = null; return; } ctx.clicar(t, e); }}
    onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
    onPointerDown={(e) => {
      if (e.pointerType !== "touch" || ctx.selecionando) return;
      const { clientX: x, clientY: y } = e;
      toque.current = { disparou: false, timer: window.setTimeout(() => { if (toque.current) toque.current.disparou = true; navigator.vibrate?.(12); ctx.opcoes(t, x, y); }, TEMPO_TOQUE_LONGO_MS) };
    }}
    onContextMenu={(e) => { e.preventDefault(); cancelarToque(); if (toque.current?.disparou) return; ctx.opcoes(t, e.clientX, e.clientY); }}
    onPointerUp={cancelarToque} onPointerLeave={cancelarToque} onPointerCancel={cancelarToque}
  >
    {movel ? <>
      <span className="cofre-tx-icone" onClick={ctx.selecionando ? (e) => { e.stopPropagation(); ctx.alternar(t.id, e); } : undefined}>{ctx.selecionando ? <CaixaEcos marcada={marcado} rotulo={`Selecionar ${t.descricao}`} aoAlternar={(e) => ctx.alternar(t.id, e)} /> : t.tipo === "entrada" ? <ArrowDownLeft size={17} strokeWidth={2} /> : <ArrowUpRight size={17} strokeWidth={2} />}</span>
      <span className="cofre-tx-texto"><b>{t.descricao}</b><small>{pagador ?? categoria?.nome ?? "Sem pagador"}</small></span>
      <span className="cofre-tx-valor"><strong data-tipo={t.tipo}><i className="cofre-tx-moeda">R$</i>{formatMoeda(t.valor_centavos).replace(/R\$\s*/, "")}</strong><time>{dataMovel(t.data)}</time></span>
    </> : <>
    <span className="cofre-transaction-lead"><Inicio t={t} categoria={categoria} ctx={ctx} /><span className="cofre-transaction-category" data-nome-claro={prefCat.claro.nome ? undefined : "off"} data-nome-escuro={prefCat.escuro.nome ? undefined : "off"} data-cor-claro={prefCat.claro.cor ? undefined : "off"} data-cor-escuro={prefCat.escuro.cor ? undefined : "off"} style={categoria?.cor ? ({ "--cat-cor": categoria.cor } as CSSProperties) : undefined} title={categoria?.nome ?? "Sem categoria"}>{categoria?.nome ?? "Sem categoria"}</span></span>
    <span className="cofre-transaction-description">
      <span className="cofre-transaction-titulo"><b>{t.descricao}</b></span>
      <small data-vazio={pagador ? undefined : ""}>{pagador ?? "Sem pagador"}{ctx.viaComprovante.has(t.id) && <i className="cofre-via-anexo">achado no comprovante</i>}</small>
    </span>
    <time>{dataBr(t.data)}</time>
    <strong data-tipo={t.tipo}><ValorComIndicador modo={ctx.modoValor} valor={t.valor_centavos} max={ctx.maxValor} cor={t.tipo === "entrada" ? "var(--cofre-income)" : "var(--cofre-expense)"}>{t.tipo === "entrada" ? "+" : "−"}{formatMoeda(t.valor_centavos)}</ValorComIndicador></strong>
    <Anexos t={t} ctx={ctx} />
    <Status t={t} />
    {ctx.autor && <Autor t={t} ctx={ctx} />}
    </>}
  </div>;
}

/** Menu de um lançamento: no celular sobe de baixo (folha); no mouse abre onde se clicou. */
function MenuLancamento({ t, x, y, movel, fechar, abrir, selecionar, efetivar, previsto, excluir }: {
  t: TransacaoApi; x: number; y: number; movel: boolean; fechar: () => void;
  abrir: () => void; selecionar: () => void; efetivar?: () => void; previsto?: () => void; excluir?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelector<HTMLButtonElement>("button")?.focus();
    if (movel) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.min(x, window.innerWidth - r.width - 8), top: Math.min(y, window.innerHeight - r.height - 8) });
  }, [movel, x, y]);
  useEffect(() => {
    const tecla = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); fechar(); } };
    window.addEventListener("keydown", tecla, true);
    return () => window.removeEventListener("keydown", tecla, true);
  }, [fechar]);
  const item = (rotulo: string, Icone: typeof Check, acao: () => void, perigo = false) => (
    <button type="button" role="menuitem" data-perigo={perigo || undefined} onClick={() => { fechar(); acao(); }}><Icone size={16} aria-hidden />{rotulo}</button>
  );
  // Portal na raiz do Cofre: fora de ancestrais com transform (o fixed ficaria preso a eles) e ainda com as variáveis do Cofre.
  return createPortal(<div className="cofre-menu-lanc-fundo" data-movel={movel || undefined} onPointerDown={(e) => { if (e.target === e.currentTarget) fechar(); }} onContextMenu={(e) => { e.preventDefault(); fechar(); }}>
    <div ref={ref} role="menu" aria-label={`Opções de ${t.descricao}`} className="cofre-menu-lanc" style={movel ? undefined : pos ?? { left: x, top: y, visibility: "hidden" }}>
      <p className="cofre-menu-lanc-titulo"><b>{t.descricao}</b><span>{dataBr(t.data)} · {t.tipo === "entrada" ? "+" : "−"}{formatMoeda(t.valor_centavos)}</span></p>
      {item("Abrir lançamento", SquarePen, abrir)}
      {efetivar && item("Efetivar", Check, efetivar)}
      {previsto && item("Marcar como previsto", Clock3, previsto)}
      {item("Selecionar", ListChecks, selecionar)}
      {excluir && item("Excluir", Trash2, excluir, true)}
    </div>
  </div>, document.querySelector(".cofre-app") ?? document.body);
}

interface ColunaTabela { id: string; nome: string; largura: number; ordem?: Ordem; padrao?: boolean; celula: (t: TransacaoApi, ctx: Contexto, cat?: CategoriaApi) => ReactNode }
const VAZIO = <span className="cofre-table-vazio">—</span>;
const dataHora = (iso: string) => { const d = new Date(isoDoSqlite(iso)); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); };
const COLUNAS: ColunaTabela[] = [
  { id: "categoria", nome: "Categoria", largura: 190, ordem: "categoria", padrao: true, celula: (t, ctx, cat) => <span className="cofre-table-cat"><Inicio t={t} categoria={cat} ctx={ctx} /><span>{cat?.nome ?? "—"}</span></span> },
  { id: "data", nome: "Data", largura: 100, ordem: "data", padrao: true, celula: (t) => dataBr(t.data) },
  { id: "descricao", nome: "Descrição", largura: 300, ordem: "descricao", padrao: true, celula: (t, ctx) => <><b>{t.descricao}</b>{ctx.viaComprovante.has(t.id) && <i className="cofre-via-anexo">achado no comprovante</i>}</> },
  { id: "pagador", nome: "Pagador", largura: 170, ordem: "pagador", padrao: true, celula: (t, ctx) => ctx.pagadores.get(t.beneficiario_id ?? "") ?? VAZIO },
  { id: "pagamento", nome: "Pagamento", largura: 120, ordem: "pagamento", padrao: true, celula: (t, ctx) => ctx.forma(t.forma_pagamento) || VAZIO },
  { id: "valor", nome: "Valor", largura: 130, ordem: "valor", padrao: true, celula: (t, ctx) => <strong data-tipo={t.tipo}><ValorComIndicador modo={ctx.modoValor} valor={t.valor_centavos} max={ctx.maxValor} cor={t.tipo === "entrada" ? "var(--cofre-income)" : "var(--cofre-expense)"}>{t.tipo === "entrada" ? "+" : "−"}{formatMoeda(t.valor_centavos)}</ValorComIndicador></strong> },
  { id: "anexos", nome: "Anexos", largura: 90, padrao: true, celula: (t, ctx) => <Anexos t={t} ctx={ctx} /> },
  { id: "status", nome: "Status", largura: 100, padrao: true, celula: (t) => <Status t={t} /> },
  { id: "autor", nome: "Lançado por", largura: 170, padrao: true, celula: (t, ctx) => <Autor t={t} ctx={ctx} comNome /> },
  { id: "conta", nome: "Conta", largura: 150, celula: (t, ctx) => ctx.contas.get(t.conta_id ?? "")?.nome ?? VAZIO },
  { id: "tipo", nome: "Tipo", largura: 100, celula: (t) => t.tipo === "entrada" ? "Receita" : "Despesa" },
  { id: "recorrencia", nome: "Recorrência", largura: 120, padrao: true, celula: (t) => t.transacao_recorrente_id ? "Recorrente" : "Pontual" },
  { id: "conciliada", nome: "Conciliada", largura: 110, celula: (t) => ehPrevista(t.id) ? VAZIO : t.conciliada ? "Sim" : "Não" },
  { id: "notas", nome: "Notas fiscais", largura: 110, celula: (t) => t.notas_fiscais ? String(t.notas_fiscais) : VAZIO },
  { id: "observacoes", nome: "Observações", largura: 240, celula: (t) => t.observacoes || VAZIO },
  { id: "origem", nome: "Origem", largura: 120, celula: (t) => t.origem || VAZIO },
  { id: "criado", nome: "Criado em", largura: 140, celula: (t) => ehPrevista(t.id) ? VAZIO : dataHora(t.criado_em) },
  { id: "atualizado", nome: "Atualizado em", largura: 140, celula: (t) => ehPrevista(t.id) ? VAZIO : dataHora(t.atualizado_em) },
];
const CHAVE_LARGURAS = "ecos:cofre:tabela-larguras";
const CHAVE_COLUNAS = "ecos:cofre:tabela-colunas";
const CHAVE_ORDEM_COLUNAS = "ecos:cofre:tabela-ordem";
function lerOrdemColunas(): string[] {
  try { const v = JSON.parse(localStorage.getItem(CHAVE_ORDEM_COLUNAS) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
}
function lerLarguras(): Record<string, number> {
  try { const v = JSON.parse(localStorage.getItem(CHAVE_LARGURAS) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function lerColunasVisiveis(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE_COLUNAS) ?? "null");
    if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === "string"));
  } catch { /* usa o padrão */ }
  return new Set(COLUNAS.filter((c) => c.padrao).map((c) => c.id));
}
function salvarColunasVisiveis(v: Set<string>) { try { localStorage.setItem(CHAVE_COLUNAS, JSON.stringify([...v])); } catch { /* vale só nesta sessão */ } }

/** Número que "corre" até o novo valor (≈ 0,5 s), para a soma não trocar seca quando o filtro muda. */
function useNumeroAnimado(alvo: number): number {
  const [valor, setValor] = useState(alvo);
  const atual = useRef(alvo);
  useEffect(() => {
    if (typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { atual.current = alvo; setValor(alvo); return; }
    const de = atual.current, inicio = performance.now();
    let quadro = 0;
    const passo = (agora: number) => {
      const t = Math.min(1, (agora - inicio) / 500), suave = 1 - Math.pow(1 - t, 3);
      atual.current = Math.round(de + (alvo - de) * suave);
      setValor(atual.current);
      if (t < 1) quadro = window.requestAnimationFrame(passo);
    };
    quadro = window.requestAnimationFrame(passo);
    return () => window.cancelAnimationFrame(quadro);
  }, [alvo]);
  return valor;
}

/** Quanto ainda falta pagar (e receber): soma das previstas (efetivadas não entram) da lista que está na tela, com os filtros aplicados. */
function Pendencias({ lista }: { lista: TransacaoApi[] }) {
  const { pagar, receber, qtdPagar, qtdReceber } = useMemo(() => {
    let pagar = 0, receber = 0, qtdPagar = 0, qtdReceber = 0;
    for (const t of lista) {
      if (t.status !== "pendente") continue;
      if (t.tipo === "saida") { pagar += t.valor_centavos; qtdPagar++; } else { receber += t.valor_centavos; qtdReceber++; }
    }
    return { pagar, receber, qtdPagar, qtdReceber };
  }, [lista]);
  const pagarAnimado = useNumeroAnimado(pagar), receberAnimado = useNumeroAnimado(receber);
  if (!qtdPagar && !qtdReceber) return null;
  return <div className="cofre-pendencias" role="status" aria-live="polite">
    {qtdPagar > 0 && <span className="cofre-pendencia" data-tipo="saida" title={`${qtdPagar} despesa${qtdPagar === 1 ? "" : "s"} prevista${qtdPagar === 1 ? "" : "s"} nesta lista`}><i />Falta pagar<b>{formatMoeda(pagarAnimado)}</b></span>}
    {qtdReceber > 0 && <span className="cofre-pendencia" data-tipo="entrada" title={`${qtdReceber} receita${qtdReceber === 1 ? "" : "s"} prevista${qtdReceber === 1 ? "" : "s"} nesta lista`}><i />Falta receber<b>{formatMoeda(receberAnimado)}</b></span>}
  </div>;
}

/** Filtro por categoria (várias de uma vez): botão no estilo dos chips, com a lista de categorias num menu. */
function MenuCategorias({ categorias, selecionadas, aoMudar }: { categorias: CategoriaApi[]; selecionadas: Set<string>; aoMudar: (s: Set<string>) => void }) {
  const [aberto, setAberto] = useState(false);
  const fechar = useCallback(() => setAberto(false), []);
  const n = selecionadas.size;
  return <div className="cofre-cat-filter">
    <button type="button" className="cofre-filter-chip" data-ativo={n > 0 || undefined} aria-pressed={n > 0} aria-haspopup="dialog" aria-expanded={aberto} onClick={() => setAberto((v) => !v)}>
      <Tag size={14} />{n === 0 ? "Categorias" : n === 1 ? (selecionadas.has(SEM_CATEGORIA) ? "Sem categoria" : categoriasPorId(categorias, selecionadas)) : `${n} categorias`}<ChevronDown size={13} />
    </button>
    {aberto && <FiltroCategoriasMenu categorias={categorias} selecionadas={selecionadas} aoMudar={aoMudar} aoFechar={fechar} />}
  </div>;
}
function categoriasPorId(categorias: CategoriaApi[], sel: Set<string>): string {
  const c = categorias.find((x) => sel.has(x.id));
  return c ? caminhoCompleto(c, new Map(categorias.map((x) => [x.id, x]))) : "1 categoria";
}

/** Escolha do campo de ordenação da lista, num menu próprio (o seletor nativo do navegador destoa do resto do Cofre). */
function MenuOrdenar({ valor, aoMudar }: { valor: Ordem; aoMudar: (o: Ordem) => void }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: PointerEvent) => { if (!raiz.current?.contains(e.target as Node)) setAberto(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setAberto(false); };
    document.addEventListener("pointerdown", fora); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", fora); document.removeEventListener("keydown", esc); };
  }, [aberto]);
  return <div className="cofre-sort-menu" ref={raiz}>
    <button type="button" className="cofre-sort-trigger" aria-haspopup="listbox" aria-expanded={aberto} aria-label="Ordenar por" onClick={() => setAberto((v) => !v)}>{ROTULO_ORDEM[valor]}<ChevronDown size={13} /></button>
    {aberto && <div className="cofre-sort-list" role="listbox" aria-label="Ordenar por">
      {CHAVES_ORDEM.map((k) => <button key={k} type="button" role="option" aria-selected={k === valor} onClick={() => { aoMudar(k); setAberto(false); }}>{ROTULO_ORDEM[k]}{k === valor && <Check size={13} />}</button>)}
    </div>}
  </div>;
}

/** Botão "Colunas": escolhe quais informações do lançamento viram colunas da tabela. */
function MenuColunas({ visiveis, autor, aoMudar }: { visiveis: Set<string>; autor: boolean; aoMudar: (v: Set<string>) => void }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: PointerEvent) => { if (!raiz.current?.contains(e.target as Node)) setAberto(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setAberto(false); };
    document.addEventListener("pointerdown", fora); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", fora); document.removeEventListener("keydown", esc); };
  }, [aberto]);
  const alternar = (id: string) => { const n = new Set(visiveis); if (n.has(id)) n.delete(id); else n.add(id); aoMudar(n); };
  return <div className="cofre-columns-wrap" ref={raiz}>
    <button className="cofre-columns-button" title="Colunas" aria-label="Configurar colunas" aria-expanded={aberto} onClick={() => setAberto((v) => !v)}><Columns3 size={15} /></button>
    {aberto && <div className="cofre-columns-menu" role="menu" aria-label="Colunas da tabela">
      <p>Colunas</p>
      {COLUNAS.filter((c) => c.id !== "autor" || autor).map((c) => <label key={c.id}><input type="checkbox" checked={visiveis.has(c.id)} disabled={c.id === "descricao"} onChange={() => alternar(c.id)} />{c.nome}</label>)}
      <button type="button" onClick={() => aoMudar(new Set(COLUNAS.filter((c) => c.padrao).map((c) => c.id)))}>Restaurar padrão</button>
    </div>}
  </div>;
}

function Tabela({ rows, ctx, ordem, ordenar, visiveis }: { rows: TransacaoApi[]; ctx: Contexto; ordem: { chave: Ordem; dir: 1 | -1 }; ordenar: (k: Ordem) => void; visiveis: Set<string> }) {
  const [larguras, setLarguras] = useState(lerLarguras);
  const atuais = useRef(larguras);
  const [ordemIds, setOrdemIds] = useState(lerOrdemColunas);
  const [arrasto, setArrasto] = useState<{ id: string; dx: number } | null>(null);
  const arrastoRef = useRef<{ id: string; x: number; ativo: boolean; dx: number } | null>(null);
  const cliqueSuprimido = useRef(false);
  const arraste = useRef<{ id: string; x: number; largura: number } | null>(null);
  const posicao = (id: string) => { const i = ordemIds.indexOf(id); return i < 0 ? ordemIds.length + COLUNAS.findIndex((c) => c.id === id) : i; };
  const colunas = COLUNAS.filter((c) => (c.id === "descricao" || visiveis.has(c.id)) && (c.id !== "autor" || ctx.autor)).sort((a, b) => posicao(a.id) - posicao(b.id));
  const larguraDe = (c: ColunaTabela) => (larguras[c.id] ?? c.largura) + (c.id === "valor" ? ({ numero: 0, barra: 66, anel: 34 })[ctx.modoValor] : 0);
  const total = colunas.reduce((soma, c) => soma + larguraDe(c), 0);
  /** Onde cada coluna fica durante o arrasto: a arrastada segue o ponteiro (só na horizontal) e as vizinhas abrem espaço. */
  function layoutArrasto() {
    if (!arrasto) return null;
    const larguras = colunas.map(larguraDe);
    const idx = colunas.findIndex((c) => c.id === arrasto.id);
    const esquerda = larguras.slice(0, idx).reduce((x, l) => x + l, 0);
    const dx = Math.min(Math.max(arrasto.dx, -esquerda), total - esquerda - larguras[idx]);
    const centro = esquerda + larguras[idx] / 2 + dx;
    const deslocamentos = new Map<string, number>();
    let inicio = 0, destino = idx;
    colunas.forEach((c, j) => {
      const centroJ = inicio + larguras[j] / 2;
      if (j > idx && centro > centroJ) { deslocamentos.set(c.id, -larguras[idx]); destino = j; }
      if (j < idx && centro < centroJ) { deslocamentos.set(c.id, larguras[idx]); if (destino === idx || j < destino) destino = j; }
      inicio += larguras[j];
    });
    deslocamentos.set(arrasto.id, dx);
    return { deslocamentos, destino, idx };
  }
  const arrastando = layoutArrasto();
  const estiloColuna = (id: string): CSSProperties | undefined => {
    const d = arrastando?.deslocamentos.get(id);
    return d === undefined ? undefined : { transform: `translateX(${d}px)` };
  };
  function iniciarArrasto(e: React.PointerEvent<HTMLElement>, id: string) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[role="separator"]')) return;
    arrastoRef.current = { id, x: e.clientX, ativo: false, dx: 0 };
    const mover = (ev: PointerEvent) => {
      const a = arrastoRef.current; if (!a) return;
      a.dx = ev.clientX - a.x;
      if (!a.ativo && Math.abs(a.dx) < 5) return;
      a.ativo = true;
      setArrasto({ id: a.id, dx: a.dx });
    };
    const terminar = () => {
      window.removeEventListener("pointermove", mover); window.removeEventListener("pointerup", terminar); window.removeEventListener("pointercancel", terminar);
      const a = arrastoRef.current; arrastoRef.current = null;
      if (!a?.ativo) return;
      cliqueSuprimido.current = true;
      window.setTimeout(() => { cliqueSuprimido.current = false; }, 0);
      setArrasto((atual) => {
        if (atual) {
          const ids = colunas.map((c) => c.id);
          const larguras = colunas.map(larguraDe);
          const idx = ids.indexOf(a.id);
          const esquerda = larguras.slice(0, idx).reduce((x, l) => x + l, 0);
          const dx = Math.min(Math.max(a.dx, -esquerda), total - esquerda - larguras[idx]);
          const centro = esquerda + larguras[idx] / 2 + dx;
          let destino = idx, inicio = 0;
          ids.forEach((_, j) => {
            const centroJ = inicio + larguras[j] / 2;
            if (j > idx && centro > centroJ) destino = j;
            if (j < idx && centro < centroJ && destino === idx) destino = j;
            inicio += larguras[j];
          });
          if (destino !== idx) {
            ids.splice(idx, 1); ids.splice(destino, 0, a.id);
            setOrdemIds(ids);
            try { localStorage.setItem(CHAVE_ORDEM_COLUNAS, JSON.stringify(ids)); } catch { /* vale só nesta sessão */ }
          }
        }
        return null;
      });
    };
    window.addEventListener("pointermove", mover); window.addEventListener("pointerup", terminar); window.addEventListener("pointercancel", terminar);
  }
  function salvar(l: Record<string, number>) { try { localStorage.setItem(CHAVE_LARGURAS, JSON.stringify(l)); } catch { /* vale só nesta sessão */ } }
  function mover(e: React.PointerEvent<HTMLElement>) {
    const a = arraste.current; if (!a) return;
    atuais.current = { ...atuais.current, [a.id]: Math.max(60, Math.round(a.largura + e.clientX - a.x)) };
    setLarguras(atuais.current);
  }
  function soltar() { if (!arraste.current) return; arraste.current = null; salvar(atuais.current); }
  return <div className="cofre-table-scroll"><table className="cofre-transactions-table" data-arrastando={arrasto ? "" : undefined} style={{ width: total }}>
    <colgroup>{colunas.map((c) => <col key={c.id} style={{ width: larguraDe(c) }} />)}</colgroup>
    <thead><tr>{colunas.map((c) => <th key={c.id} aria-label={c.nome} data-arrastada={arrasto?.id === c.id ? "" : undefined} style={estiloColuna(c.id)} onPointerDown={(e) => iniciarArrasto(e, c.id)} onClickCapture={(e) => { if (cliqueSuprimido.current) { e.stopPropagation(); e.preventDefault(); } }}>
      {c.ordem ? <button onClick={() => ordenar(c.ordem!)}>{c.nome}<span>{ordem.chave === c.ordem ? (ordem.dir === 1 ? "↑" : "↓") : "↕"}</span></button> : c.nome}
      <span role="separator" aria-orientation="vertical" aria-label={`Redimensionar ${c.nome}`} title="Arraste para redimensionar — duplo clique restaura" className="cofre-col-resize"
        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); arraste.current = { id: c.id, x: e.clientX, largura: larguraDe(c) }; }}
        onPointerMove={mover} onPointerUp={soltar} onPointerCancel={soltar}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={() => { const { [c.id]: _, ...resto } = atuais.current; atuais.current = resto; setLarguras(resto); salvar(resto); }} />
    </th>)}</tr></thead>
    <tbody>{rows.map((t) => {
      const cat = ctx.categorias.get(t.categoria_id ?? "");
      return <tr key={t.id} className={ctx.selecionados.has(t.id) ? "selected" : ""} onClick={(e) => ctx.clicar(t, e)} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }} style={cat ? { boxShadow: `inset 3px 0 0 ${cat.cor}` } : {}}>
        {colunas.map((c) => <td key={c.id} data-arrastada={arrasto?.id === c.id ? "" : undefined} style={estiloColuna(c.id)}>{c.celula(t, ctx, cat)}</td>)}
      </tr>;
    })}</tbody>
  </table></div>;
}
