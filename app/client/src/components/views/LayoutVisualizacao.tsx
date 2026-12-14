import { useEffect, useRef, useState, type KeyboardEvent as TeclaReact, type MouseEvent, type PointerEvent as PonteiroReact, type ReactNode } from "react";
import { CheckCircle2, FileText, ChevronLeft, GripVertical, ChevronRight, Clock, Flag, ListChecks, MoreHorizontal, Network, Paperclip, Link2 } from "lucide-react";
import { AvatarUsuario } from "@/components/common/AvatarUsuario";
import { CAMPOS_VISAO, camposDaVisao, camposPadraoDaLista, diaDoItem, gruposDaVisao, valorDoCampo, type LayoutVisao, type VisualizacaoPersonalizada } from "@/lib/visualizacoes";
import type { MenuDoItem } from "./MenuDoItem";
import { ColunasGrade, ConteudoNotaGrade } from "./ConteudoNotaGrade";
import { previewDaNota } from "@/lib/note-media";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { tarefas } from "@/lib/api";
import { useRefreshBus } from "@/lib/refresh-bus";
import { definirStatusOtimista } from "@/lib/status-otimista";
import { mensagemDeErro } from "@/lib/erros";
import { avisar } from "@/lib/toast";
import { lerPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import type { FeedItem } from "@/lib/types";
import { CLASSE_PRIORIDADE, ROTULO_PRIORIDADE, caminhoDoItem, prazoDaTarefa } from "./util";
import { tarefaAtrasada } from "./filtros/modelo";

/** Cor do ponto no cabeçalho da coluna (status e prioridade; os demais grupos ficam neutros). */
const PONTO_GRUPO: Record<string, string> = {
  Pendente: "rgb(217 115 13)", "Concluída": "rgb(68 131 97)", Arquivada: "rgb(145 145 145)",
  Alta: "rgb(212 76 71)", "Média": "rgb(217 115 13)", Baixa: "rgb(51 126 169)",
};
const diaLocal = (data: Date) => data.toLocaleDateString("sv-SE");
const nomeDoMes = (data: Date) => data.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
const rotuloDia = (dia: string) => dia ? dia.split("-").reverse().join("/") : "Sem data";

interface Props {
  visao: VisualizacaoPersonalizada;
  modo: LayoutVisao;
  itens: FeedItem[];
  desktop: boolean;
  selecionados: Set<string>;
  selecionar: (evento: MouseEvent, item: FeedItem) => boolean;
  envolver: (item: FeedItem, conteudo: ReactNode, saindo?: boolean, entrando?: boolean, naGrade?: boolean | "coluna" | "linha" | "nota") => ReactNode;
  tabela: (itens: FeedItem[]) => ReactNode;
  menuItem: MenuDoItem;
  /** Pasta aberta na tela ("" = raiz): o agrupamento por pasta conta a partir dela. */
  pastaBase?: string;
}

export function LayoutVisualizacao({ visao, modo, itens, desktop, selecionados, selecionar, envolver, tabela, menuItem, pastaBase = "" }: Props) {
  const abrir = useAbrirDocumento();
  const { notificar } = useRefreshBus();
  const [mes, setMes] = useState(() => { const hoje = new Date(); return new Date(hoje.getFullYear(), hoje.getMonth(), 1); });
  const [diaAtivo, setDiaAtivo] = useState(() => diaLocal(new Date()));
  const campos = visao.campos ?? (modo === "lista" ? camposPadraoDaLista(visao.contexto) : camposDaVisao(visao.contexto));
  // Kanban é um Board agrupado por status em colunas; o Board só vira colunas quando há agrupamento e a disposição pede.
  const estiloBoard = modo === "board" || modo === "kanban";
  const campoData = visao.data ?? (visao.contexto === "tarefas" ? "prazo" : "criada");
  const agrupar = visao.agrupar === undefined
    ? (modo === "kanban" || modo === "board" || modo === "grafico" || modo === "agrupada") && !(modo === "board" && visao.contexto !== "tarefas") ? (visao.contexto === "tarefas" ? "status" : "pasta") : null
    : visao.agrupar;
  const grupos = gruposDaVisao(itens, agrupar, pastaBase);
  // Mosaico: os grupos do Board viram blocos numa grade que quebra em linhas (só rolagem vertical). "secoes" é o nome antigo dessa disposição.
  const mosaico = modo === "board" && !!agrupar && (visao.disposicao === "mosaico" || visao.disposicao === "secoes");
  const quadro = modo === "kanban" || (modo === "board" && !!agrupar && !mosaico);
  /** Grupos como blocos com cabeçalho, alça de ordem e cartões arrastáveis: as colunas (lado a lado) e o mosaico. */
  const blocos = quadro || mosaico;
  // No celular os visuais são trocados: o Board sem agrupamento vira as duas colunas e a Grade, a coluna de alturas livres.
  const duasColunas = !desktop && modo === "board" && !blocos;
  const alturaLivre = !desktop && modo === "grade" ? true : estiloBoard && !duasColunas;
  const moverPor = blocos && (agrupar === "status" || agrupar === "prioridade") ? agrupar : null;
  const destinos = moverPor === "status"
    ? [{ id: "pendente", nome: "Pendente" }, { id: "concluida", nome: "Concluída" }, { id: "arquivada", nome: "Arquivada" }] as const
    : [{ id: "alta", nome: "Alta" }, { id: "media", nome: "Média" }, { id: "baixa", nome: "Baixa" }] as const;
  const [movendo, setMovendo] = useState<string | null>(null);

  // Ordem das colunas do quadro: guardada neste aparelho, por visualização e por agrupamento.
  const chaveOrdem = `ecos:quadro-ordem:${visao.id}:${agrupar ?? ""}`;
  const lerOrdem = (): string[] => { try { const v = JSON.parse(localStorage.getItem(chaveOrdem) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
  const [ordemColunas, setOrdemColunas] = useState<string[]>(lerOrdem);
  useEffect(() => { setOrdemColunas(lerOrdem()); }, [chaveOrdem]);
  const trilhoQuadro = useRef<HTMLDivElement>(null);
  const gestoColuna = useRef<{ ponteiro: number; inicio: number; rolagem: number; origem: number; chaves: string[]; larguras: number[]; centros: number[]; destino: number; ultimoX: number; inicioY: number; ultimoY: number; caixas: { left: number; top: number; w: number; h: number }[] } | null>(null);
  const bordaColuna = useRef(0);
  const [arrasteColuna, setArrasteColuna] = useState<{ origem: number; destino: number; dx: number; dy: number; larguras: number[]; caixas: { left: number; top: number; w: number; h: number }[]; assentando?: boolean } | null>(null);
  function guardarOrdem(chaves: string[]) {
    setOrdemColunas(chaves);
    try { localStorage.setItem(chaveOrdem, JSON.stringify(chaves)); } catch { /* sem armazenamento: vale nesta sessão */ }
  }
  function calcularArrasteColuna() {
    const g = gestoColuna.current; const trilho = trilhoQuadro.current;
    if (!g || !trilho) return;
    const dx = g.ultimoX - g.inicio + trilho.scrollLeft - g.rolagem;
    if (mosaico) {
      // Grade: o destino é o bloco cujo centro está mais perto do centro do bloco arrastado.
      const dy = g.ultimoY - g.inicioY;
      const o = g.caixas[g.origem];
      const cx = o.left + o.w / 2 + dx; const cy = o.top + o.h / 2 + dy;
      let melhor = g.origem; let menor = Infinity;
      g.caixas.forEach((c, i) => { const d = (c.left + c.w / 2 - cx) ** 2 + (c.top + c.h / 2 - cy) ** 2; if (d < menor) { menor = d; melhor = i; } });
      g.destino = melhor;
      setArrasteColuna({ origem: g.origem, destino: g.destino, dx, dy, larguras: g.larguras, caixas: g.caixas });
      return;
    }
    const centro = g.centros[g.origem] + dx;
    g.destino = g.centros.filter((c, i) => i !== g.origem && c < centro).length;
    setArrasteColuna({ origem: g.origem, destino: g.destino, dx, dy: 0, larguras: g.larguras, caixas: g.caixas });
  }
  function iniciarArrasteColuna(e: PonteiroReact<HTMLElement>, origem: number) {
    const trilho = trilhoQuadro.current;
    if (!trilho || e.button !== 0 || gestoColuna.current) return;
    const secoes = Array.from(trilho.querySelectorAll<HTMLElement>("[data-coluna-quadro]"));
    if (secoes.length < 2) return;
    const caixas = secoes.map((el) => el.getBoundingClientRect());
    gestoColuna.current = { ponteiro: e.pointerId, inicio: e.clientX, rolagem: trilho.scrollLeft, origem, chaves: secoes.map((el) => el.dataset.colunaQuadro ?? ""), larguras: caixas.map((c) => c.width), centros: caixas.map((c) => c.left + c.width / 2), destino: origem, ultimoX: e.clientX, inicioY: e.clientY, ultimoY: e.clientY, caixas: caixas.map((c) => ({ left: c.left, top: c.top, w: c.width, h: c.height })) };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    calcularArrasteColuna();
  }
  function moverArrasteColuna(e: PonteiroReact<HTMLElement>) {
    const g = gestoColuna.current; const trilho = trilhoQuadro.current;
    if (!g || !trilho || g.ponteiro !== e.pointerId) return;
    g.ultimoX = e.clientX;
    g.ultimoY = e.clientY;
    const area = trilho.getBoundingClientRect();
    bordaColuna.current = mosaico ? 0 : e.clientX > area.right - 56 ? 14 : e.clientX < area.left + 56 ? -14 : 0;
    calcularArrasteColuna();
  }
  function encerrarArrasteColuna(e: PonteiroReact<HTMLElement>, confirmar: boolean) {
    const g = gestoColuna.current;
    if (!g || g.ponteiro !== e.pointerId) return;
    gestoColuna.current = null;
    bordaColuna.current = 0;
    if (!confirmar || g.destino === g.origem) { setArrasteColuna(null); return; }
    // Assenta a coluna no lugar novo com a mesma animação e só então grava a ordem.
    if (mosaico) {
      const nova = g.chaves.filter((_, i) => i !== g.origem);
      nova.splice(g.destino, 0, g.chaves[g.origem]);
      const o = g.caixas[g.origem]; const d = g.caixas[g.destino];
      setArrasteColuna({ origem: g.origem, destino: g.destino, dx: d.left - o.left, dy: d.top - o.top, larguras: g.larguras, caixas: g.caixas, assentando: true });
      window.setTimeout(() => { guardarOrdem(nova); setArrasteColuna(null); }, 200);
      return;
    }
    const GAP = 12;
    const cruzadas = g.destino > g.origem ? g.larguras.slice(g.origem + 1, g.destino + 1) : g.larguras.slice(g.destino, g.origem);
    const dxFinal = (g.destino > g.origem ? 1 : -1) * cruzadas.reduce((soma, w) => soma + w + GAP, 0);
    const nova = g.chaves.filter((_, i) => i !== g.origem);
    nova.splice(g.destino, 0, g.chaves[g.origem]);
    setArrasteColuna({ origem: g.origem, destino: g.destino, dx: dxFinal, dy: 0, larguras: g.larguras, caixas: g.caixas, assentando: true });
    window.setTimeout(() => { guardarOrdem(nova); setArrasteColuna(null); }, 200);
  }
  function teclarColuna(e: TeclaReact, chaves: string[], indice: number) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const destino = indice + (e.key === "ArrowLeft" ? -1 : 1);
    if (destino < 0 || destino >= chaves.length) return;
    e.preventDefault();
    const nova = [...chaves]; nova.splice(destino, 0, nova.splice(indice, 1)[0]);
    guardarOrdem(nova);
    requestAnimationFrame(() => trilhoQuadro.current?.querySelector<HTMLElement>(`[data-coluna-quadro="${CSS.escape(chaves[indice])}"] [data-alca-coluna]`)?.focus());
  }
  // Ordem manual dos cartões dentro de cada coluna: guardada neste aparelho, por visualização e agrupamento.
  const chaveCartoes = `ecos:quadro-cartoes:${visao.id}:${agrupar ?? ""}`;
  const lerCartoes = (): Record<string, string[]> => { try { const v = JSON.parse(localStorage.getItem(chaveCartoes) ?? "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const [ordemCartoes, setOrdemCartoes] = useState<Record<string, string[]>>(lerCartoes);
  useEffect(() => { setOrdemCartoes(lerCartoes()); }, [chaveCartoes]);
  const gestoCartao = useRef(false);
  const linhaInsercao = useRef<HTMLDivElement>(null);
  const [alvoCartao, setAlvoCartao] = useState<string | null>(null);
  function ordenarCartoes(chave: string, lista: FeedItem[]) {
    const ordem = ordemCartoes[chave];
    if (!ordem?.length) return lista;
    const pos = (item: FeedItem) => { const i = ordem.indexOf(item.id); return i < 0 ? 1e6 : i; };
    return [...lista].sort((a, b) => pos(a) - pos(b));
  }
  function guardarCartoes(nova: Record<string, string[]>) {
    setOrdemCartoes(nova);
    try { localStorage.setItem(chaveCartoes, JSON.stringify(nova)); } catch { /* vale nesta sessão */ }
  }
  /** Anima de volta ao lugar (FLIP) todos os cartões que mudaram de posição, a partir dos retângulos de antes. */
  function deslizarCartoes(antes: Map<string, DOMRect>) {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const movidos: HTMLElement[] = [];
      trilhoQuadro.current?.querySelectorAll<HTMLElement>("[data-cartao-quadro]").forEach((no) => {
        const a = antes.get(no.dataset.cartaoQuadro ?? ""); if (!a) return;
        const b = no.getBoundingClientRect();
        const dx = a.left - b.left; const dy = a.top - b.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        no.style.transition = "none"; no.style.transform = `translate3d(${dx}px,${dy}px,0)`; movidos.push(no);
      });
      if (!movidos.length) return;
      void trilhoQuadro.current?.offsetWidth;
      for (const no of movidos) { no.style.transition = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)"; no.style.transform = ""; }
      window.setTimeout(() => { for (const no of movidos) no.style.transition = ""; }, 260);
    }));
  }
  function iniciarArrasteCartao(e: PonteiroReact<HTMLElement>, item: FeedItem) {
    const el = e.currentTarget; const trilho = trilhoQuadro.current;
    if (e.button !== 0 || gestoCartao.current || !trilho || !blocos || !desktop) return;
    if ((e.target as HTMLElement).closest("[data-sem-arrastar]")) return;
    const pointerId = e.pointerId; const inicio = { x: e.clientX, y: e.clientY };
    const origem = el.closest<HTMLElement>("[data-coluna-quadro]")?.dataset.colunaQuadro ?? "";
    const podeMudar = !!moverPor && item.tipo === "tarefa";
    gestoCartao.current = true;
    let comecou = false; let quadroAnim = 0; let ultimo = inicio;
    let clone: HTMLElement | null = null; let caixa: DOMRect | null = null;
    let medidas: { colunas: { chave: string; rect: DOMRect }[]; cartoes: { id: string; coluna: string; rect: DOMRect }[] } | null = null;
    let alvo: { coluna: string; indice: number } | null = null;

    function medir() {
      const colunas = Array.from(trilho!.querySelectorAll<HTMLElement>("[data-coluna-quadro]")).map((c) => ({ chave: c.dataset.colunaQuadro ?? "", rect: c.getBoundingClientRect() }));
      const cartoes = Array.from(trilho!.querySelectorAll<HTMLElement>("[data-cartao-quadro]")).filter((c) => c !== el)
        .map((c) => ({ id: c.dataset.cartaoQuadro ?? "", coluna: c.closest<HTMLElement>("[data-coluna-quadro]")?.dataset.colunaQuadro ?? "", rect: c.getBoundingClientRect() }));
      return { colunas, cartoes };
    }
    function desenhar() {
      quadroAnim = 0;
      if (!comecou || !clone || !caixa) return;
      medidas ??= medir();
      clone.style.transform = `translate3d(${ultimo.x - inicio.x}px,${ultimo.y - inicio.y}px,0)`;
      const { x, y } = ultimo;
      let coluna = origem;
      if (podeMudar) {
        const dentro = medidas.colunas.find((c) => x >= c.rect.left && x <= c.rect.right);
        if (dentro) coluna = dentro.chave;
      }
      const doGrupo = medidas.cartoes.filter((c) => c.coluna === coluna);
      let indice = 0; let linha: { left: number; top: number; width: number } | null = null;
      if (doGrupo.length) {
        let melhor = 0; let menor = Infinity;
        doGrupo.forEach((c, i) => { const d = Math.hypot(x - (c.rect.left + c.rect.width / 2), y - (c.rect.top + c.rect.height / 2)); if (d < menor) { menor = d; melhor = i; } });
        const ref = doGrupo[melhor].rect; const antes = y < ref.top + ref.height / 2;
        indice = melhor + (antes ? 0 : 1);
        linha = { left: ref.left, width: ref.width, top: antes ? ref.top - 6 : ref.bottom + 4 };
      } else {
        const col = medidas.colunas.find((c) => c.chave === coluna);
        if (col) linha = { left: col.rect.left + 10, width: col.rect.width - 20, top: col.rect.top + 44 };
      }
      alvo = { coluna, indice };
      setAlvoCartao((atual) => (atual === coluna ? atual : coluna));
      const barra = linhaInsercao.current;
      if (barra && linha) { barra.style.display = "block"; barra.style.transform = `translate3d(${linha.left}px,${linha.top}px,0)`; barra.style.width = `${linha.width}px`; }
    }
    const aoRolar = () => { medidas = null; if (!quadroAnim) quadroAnim = requestAnimationFrame(desenhar); };
    function aoMover(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      if (!comecou) {
        if (Math.hypot(ev.clientX - inicio.x, ev.clientY - inicio.y) < 6) return;
        comecou = true;
        caixa = el.getBoundingClientRect();
        clone = el.cloneNode(true) as HTMLElement;
        clone.removeAttribute("data-cartao-quadro");
        Object.assign(clone.style, { position: "fixed", left: `${caixa.left}px`, top: `${caixa.top}px`, width: `${caixa.width}px`, margin: "0", pointerEvents: "none", zIndex: "1000", willChange: "transform", boxShadow: "0 12px 28px rgba(0,0,0,0.28)", opacity: "0.97", cursor: "grabbing" });
        document.body.appendChild(clone);
        el.style.opacity = "0.3";
        document.body.style.cursor = "grabbing"; document.body.style.userSelect = "none";
        window.addEventListener("scroll", aoRolar, true);
      }
      ultimo = { x: ev.clientX, y: ev.clientY };
      if (!quadroAnim) quadroAnim = requestAnimationFrame(desenhar);
    }
    function finalizar(soltar: boolean) {
      window.removeEventListener("pointermove", aoMover); window.removeEventListener("pointerup", aoSoltar);
      window.removeEventListener("pointercancel", aoCancelar); window.removeEventListener("keydown", aoTecla);
      window.removeEventListener("scroll", aoRolar, true);
      if (quadroAnim) cancelAnimationFrame(quadroAnim);
      gestoCartao.current = false;
      if (!comecou) return;
      document.body.style.cursor = ""; document.body.style.userSelect = "";
      if (linhaInsercao.current) linhaInsercao.current.style.display = "none";
      setAlvoCartao(null);
      const antes = new Map<string, DOMRect>();
      trilho!.querySelectorAll<HTMLElement>("[data-cartao-quadro]").forEach((no) => { if (no !== el) antes.set(no.dataset.cartaoQuadro ?? "", no.getBoundingClientRect()); });
      if (clone) antes.set(item.id, clone.getBoundingClientRect());
      clone?.remove(); el.style.opacity = "";
      if (soltar && alvo && medidas) {
        const ids = medidas.cartoes.filter((c) => c.coluna === alvo!.coluna).map((c) => c.id);
        ids.splice(alvo.indice, 0, item.id);
        const mudouColuna = alvo.coluna !== origem;
        const nova = { ...ordemCartoes, [alvo.coluna]: ids };
        if (mudouColuna && nova[origem]) nova[origem] = nova[origem].filter((id) => id !== item.id);
        guardarCartoes(nova);
        if (mudouColuna) void mover(item.id, alvo.coluna);
      }
      deslizarCartoes(antes);
      const engolir = (ev: globalThis.MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener("click", engolir, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", engolir, true), 0);
    }
    function aoSoltar(ev: PointerEvent) { if (ev.pointerId === pointerId) finalizar(true); }
    function aoCancelar(ev: PointerEvent) { if (ev.pointerId === pointerId) finalizar(false); }
    function aoTecla(ev: KeyboardEvent) { if (ev.key === "Escape") finalizar(false); }
    window.addEventListener("pointermove", aoMover); window.addEventListener("pointerup", aoSoltar);
    window.addEventListener("pointercancel", aoCancelar); window.addEventListener("keydown", aoTecla);
  }
  // Rolagem automática nas bordas enquanto a coluna é arrastada.
  const arrastandoColuna = arrasteColuna !== null && !arrasteColuna.assentando;
  useEffect(() => {
    if (!arrastandoColuna) return;
    let quadro = 0;
    const passo = () => {
      const trilho = trilhoQuadro.current;
      if (trilho && bordaColuna.current && gestoColuna.current) { trilho.scrollLeft += bordaColuna.current; calcularArrasteColuna(); }
      quadro = requestAnimationFrame(passo);
    };
    quadro = requestAnimationFrame(passo);
    return () => cancelAnimationFrame(quadro);
  }, [arrastandoColuna]);
  async function mover(id: string, destino: string) {
    const item = itens.find((atual) => atual.tipo === "tarefa" && atual.id === id);
    if (item?.tipo !== "tarefa" || !moverPor || movendo || valorDoCampo(item, moverPor) === destino) return;
    const status = destino === "Pendente" ? "pendente" : destino === "Concluída" ? "concluida" : destino === "Arquivada" ? "arquivada" : null;
    const prioridade = destino === "Alta" ? "alta" : destino === "Média" ? "media" : destino === "Baixa" ? "baixa" : null;
    const reverter = moverPor === "status" && status ? definirStatusOtimista([id], status) : null;
    setMovendo(id);
    try {
      if (moverPor === "status" && status) await tarefas.atualizarStatus(id, status);
      if (moverPor === "prioridade" && prioridade) await tarefas.atualizar(id, { prioridade });
      notificar();
    } catch (erro) {
      reverter?.();
      avisar(mensagemDeErro(erro, "Não foi possível mover a tarefa."), "erro");
    } finally { setMovendo(null); }
  }

  /** Cartão da Grade: título com menu "…", descrição curta, progresso das subtarefas e rodapé (responsável, data, anexos e links). */
  function cartaoGrade(item: FeedItem, chave: string, aoClicar: (evento: MouseEvent) => void, aoArrastar: (evento: React.DragEvent) => void, arrastavel: boolean) {
    const tarefa = item.tipo === "tarefa" ? item : null;
    const concluida = tarefa?.status === "concluida";
    const data = tarefa ? valorDoCampo(item, "prazo") || valorDoCampo(item, "criada") : valorDoCampo(item, "criada");
    const descricao = item.tipo === "nota" ? (item.corpo ? previewDaNota(item.corpo, item.id, 480) : item.preview) : tarefa?.descricao ?? "";
    const total = tarefa?.subtarefasTotal ?? 0;
    const feitas = tarefa?.subtarefasFeitas ?? 0;
    const anexos = tarefa?.anexosTotal ?? 0;
    const links = tarefa?.linksTotal ?? 0;
    const conexoes = tarefa?.conexoesTotal ?? 0;
    const prazo = tarefa ? valorDoCampo(item, "prazo") : "";
    const pilulaData = prazo || data;
    // Pendente com prazo: vencida fica vermelha; vence hoje ou nos próximos 2 dias fica amarela.
    const prazoMs = tarefa && tarefa.status === "pendente" ? prazoDaTarefa(tarefa)?.ms : undefined;
    const inicioHoje = new Date().setHours(0, 0, 0, 0);
    const corPrazo = prazoMs === undefined ? "bg-surface-2 text-text-secondary"
      : tarefaAtrasada(tarefa!) ? "bg-error/15 text-error"
      : prazoMs - inicioHoje <= 2 * 86_400_000 ? "bg-warning/15 text-warning"
      : "bg-surface-2 text-text-secondary";
    // O rosto só ajuda onde há mais de uma pessoa: no espaço pessoal e em equipes de uma pessoa fica de fora.
    const mostrarResponsavel = (item.origemEquipe?.membros ?? 0) > 1;
    if (blocos) {
      const corData = prazoMs === undefined ? "text-text-muted" : tarefaAtrasada(tarefa!) ? "text-error" : prazoMs - inicioHoje <= 2 * 86_400_000 ? "text-warning" : "text-text-muted";
      const corBandeira = tarefa?.prioridade === "alta" ? "text-error" : tarefa?.prioridade === "media" ? "text-warning" : "text-cyan";
      return <div className={`group relative min-w-0 rounded-lg border bg-surface-1 shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-shadow hover:shadow-[0_3px_10px_rgba(0,0,0,0.12)] ${selecionados.has(chave) ? "border-steel-400" : "border-border"}`}>
        <button type="button" draggable={arrastavel} onDragStart={aoArrastar} onClick={aoClicar} className="flex w-full min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-steel-400">
          <span data-titulo-grade className={`line-clamp-3 break-words pr-6 font-body text-sm font-medium leading-snug ${concluida ? "text-text-muted line-through" : "text-text-primary"}`}>{item.titulo || "Sem título"}</span>
          {descricao && <span lang="pt-BR" className="line-clamp-2 text-left text-[13px] leading-snug text-text-muted">{descricao}</span>}
          <span className="mt-1 flex items-center justify-between gap-2 text-xs">
            <span className={`flex min-w-0 items-center gap-1.5 ${corData}`}>{pilulaData && <><Clock size={13} strokeWidth={1.75} className="shrink-0" /><span className="truncate font-mono-value">{pilulaData}</span></>}</span>
            <span className="flex shrink-0 items-center gap-2 text-text-muted">
              {total > 0 && <span className="flex items-center gap-1" title="Subtarefas"><ListChecks size={13} strokeWidth={1.75} />{feitas}/{total}</span>}
              {anexos > 0 && <span className="flex items-center gap-1" title="Anexos"><Paperclip size={13} strokeWidth={1.75} />{anexos}</span>}
              {links > 0 && <span className="flex items-center gap-1" title="Links externos"><Link2 size={13} strokeWidth={1.75} />{links}</span>}
              {conexoes > 0 && <span className="flex items-center gap-1" title="Conexões"><Network size={13} strokeWidth={1.75} />{conexoes}</span>}
              {tarefa && <span title={`Prioridade ${ROTULO_PRIORIDADE[tarefa.prioridade].toLowerCase()}`} className={corBandeira}><Flag size={13} strokeWidth={1.75} /></span>}
              {mostrarResponsavel && <AvatarUsuario usuarioId={item.dono.id} nome={item.dono.nome} corFundo={item.origemEquipe?.cor} tamanho={20} />}
            </span>
          </span>
        </button>
        <span data-sem-arrastar className="absolute right-1.5 top-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
          <button type="button" aria-label={`Ações de ${item.titulo || "item"}`} aria-haspopup="menu" aria-expanded={menuItem.chaveAberta === chave} data-gatilho-menu-explorador="" onClick={(e) => menuItem.alternarEm(item, e.currentTarget.getBoundingClientRect())}
            className="flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-3 hover:text-text-primary"><MoreHorizontal size={15} /></button>
        </span>
      </div>;
    }
    return <div className={`group relative ${alturaLivre ? "" : duasColunas ? (item.tipo === "nota" ? "min-h-[170px]" : "") : item.tipo === "nota" ? "aspect-[4/5]" : "aspect-[8/7]"} min-w-0 ${item.tipo === "nota" ? `rounded-[24px] border border-transparent bg-surface-1 ${selecionados.has(chave) ? "!border-steel-400" : ""} shadow-[0_10px_28px_-6px_rgba(70,50,30,0.14),0_1px_3px_rgba(70,50,30,0.06)] hover:shadow-[0_14px_34px_-6px_rgba(70,50,30,0.22),0_1px_3px_rgba(70,50,30,0.08)]` : `rounded-xl border shadow-[0_1px_2px_rgba(0,0,0,0.08)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.14)] ${selecionados.has(chave) ? "border-steel-400 bg-surface-2" : "border-border bg-surface-1 hover:border-steel-500/60"}`} transition-[box-shadow,border-color]`}>
      <button type="button" draggable={arrastavel} onDragStart={aoArrastar} onClick={aoClicar} className={`flex h-full w-full min-w-0 flex-col overflow-hidden text-left text-sm outline-none ${item.tipo === "nota" ? "gap-2.5 rounded-[24px] p-[22px]" : "gap-2 rounded-xl p-4"} focus-visible:ring-2 focus-visible:ring-steel-400`}>
        {item.tipo === "nota" ? <ConteudoNotaGrade titulo={item.titulo} preview={descricao} revisada={!!item.ultimaRevisaoEm} mostrarRevisao={!visao.campos || visao.campos.includes("revisao")} flexivel={alturaLivre} estreita={duasColunas} /> : <>
        <span data-titulo-grade className="flex h-7 items-center pr-9">
          {pilulaData && <span className={`flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${corPrazo}`}><Clock size={13} strokeWidth={1.75} className="shrink-0 opacity-70" /><span className="truncate font-mono-value">{pilulaData}</span></span>}
        </span>
        <span className="flex items-start gap-1.5">
          {concluida && <CheckCircle2 size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-success" />}
          <span className={`break-words font-body text-sm font-semibold ${alturaLivre || duasColunas ? "line-clamp-4" : "line-clamp-2"} leading-snug ${concluida ? "text-text-muted line-through" : "text-text-primary"}`}>{item.titulo || "Sem título"}</span>
        </span>
        {descricao && <span lang="pt-BR" className={`text-left text-[13px] leading-snug text-text-secondary ${alturaLivre || duasColunas ? "line-clamp-4" : "line-clamp-2"}`}>{descricao}</span>}
        {total > 0 && <span className="flex items-center justify-between text-[13px] text-text-secondary"><span className="flex items-center gap-1.5"><ListChecks size={15} strokeWidth={1.75} className="text-text-muted" />Subtarefas</span><span className="font-mono-value">{feitas}/{total}</span></span>}
        <span className={`${alturaLivre || duasColunas ? "mt-1" : "mt-auto"} flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs`}>
          <span className="flex min-w-0 items-center gap-2">
            {mostrarResponsavel && <AvatarUsuario usuarioId={item.dono.id} nome={item.dono.nome} corFundo={item.origemEquipe?.cor} tamanho={22} />}
            {tarefa && <span className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${CLASSE_PRIORIDADE[tarefa.prioridade]}`}><Flag size={12} strokeWidth={1.75} />{ROTULO_PRIORIDADE[tarefa.prioridade]}</span>}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-text-muted">
            {anexos > 0 && <span className="flex items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1" title="Anexos"><Paperclip size={12} strokeWidth={1.75} />{anexos}</span>}
            {links > 0 && <span className="flex items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1" title="Links externos"><Link2 size={12} strokeWidth={1.75} />{links}</span>}
            {conexoes > 0 && <span className="flex items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1" title="Conexões"><Network size={12} strokeWidth={1.75} />{conexoes}</span>}
          </span>
        </span>
        </>}
      </button>
      <span data-sem-arrastar className="absolute right-3 top-4 pointer-events-none opacity-0 [[data-ponteiro=fino]_&]:group-hover:pointer-events-auto [[data-ponteiro=fino]_&]:group-hover:opacity-100 [&:has(:focus-visible)]:pointer-events-auto [&:has(:focus-visible)]:opacity-100" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label={`Ações de ${item.titulo || "item"}`} aria-haspopup="menu" aria-expanded={menuItem.chaveAberta === chave} data-gatilho-menu-explorador="" onClick={(e) => menuItem.alternarEm(item, e.currentTarget.getBoundingClientRect())}
            className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-3 hover:text-text-primary"><MoreHorizontal size={16} /></button>
      </span>
    </div>;
  }

  /** Linha enxuta: ícone na cor da prioridade, título e, à direita, os campos escolhidos na Visão em colunas alinhadas. */
  function linhaDaLista(item: FeedItem, chave: string, aoClicar: (evento: MouseEvent) => void) {
    const cor = item.tipo === "tarefa" ? { alta: "text-error", media: "text-warning", baixa: "text-cyan" }[item.prioridade] : "text-text-muted";
    const concluida = item.tipo === "tarefa" && item.status === "concluida";
    const Icone = item.tipo === "tarefa" ? ListChecks : FileText; // o mesmo símbolo de tarefa do explorador
    const largura: Partial<Record<string, string>> = { prazo: "w-32", prioridade: "w-20", duracao: "w-20", status: "w-24", criada: "w-24", editada: "w-24", pasta: "w-40", equipe: "w-28", dono: "w-32", tags: "w-44" };
    const celulas = campos.map((campo) => ({ campo, valor: valorDoCampo(item, campo) }));
    const colunas = celulas.map(({ campo, valor }) => <span key={campo} title={`${CAMPOS_VISAO[campo]}: ${valor || "—"}`} className={`${largura[campo] ?? "w-28"} shrink-0 truncate text-xs text-text-muted ${campo === "prazo" || campo === "duracao" ? "font-mono-value" : ""} ${campo === "prioridade" && item.tipo === "tarefa" ? cor : ""}`}>{valor}</span>);
    return <button type="button" onClick={aoClicar} className={`flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-surface-2 ${selecionados.has(chave) ? "bg-surface-2" : ""}`}>
      <Icone aria-hidden data-icone-linha size={16} strokeWidth={1.75} className={`shrink-0 transition-opacity duration-150 ${cor}`} />
      <span className={`min-w-0 flex-1 truncate ${desktop ? "text-sm" : "text-[15px]"} font-medium ${concluida ? "text-text-muted line-through" : "text-text-primary"}`}>{item.titulo || "Sem título"}</span>
      {desktop && colunas.length > 0 && <span className="flex shrink-0 items-center gap-3 pr-8">{colunas}</span>}
    </button>;
  }

  function cartao(item: FeedItem, compacto = false) {
    const chave = `${item.tipo}:${item.id}`;
    const aoClicar = (evento: MouseEvent) => {
      if (!compacto || !selecionar(evento, item)) abrir(caminhoDoItem(item), evento);
    };
    const aoArrastar = (evento: React.DragEvent) => {
      evento.dataTransfer.setData("text/ecos-tarefa", item.id);
      evento.dataTransfer.effectAllowed = "move";
    };
    const arrastavel = false; // o arraste é por ponteiro (iniciarArrasteCartao), não o nativo do navegador
    const botao = (modo === "grade" || estiloBoard) && !compacto
      ? cartaoGrade(item, chave, aoClicar, aoArrastar, arrastavel)
      : modo === "lista" && !compacto ? linhaDaLista(item, chave, aoClicar)
      : <button type="button" draggable={arrastavel} onDragStart={aoArrastar} onClick={aoClicar} className={`w-full min-w-0 rounded-lg border text-left hover:bg-surface-2 ${compacto ? "px-2 py-1 text-xs" : "p-3 text-sm"} ${selecionados.has(chave) ? "border-steel-400 bg-surface-2" : "border-border bg-surface-1"}`}>
      <span className={`block font-medium text-text-primary ${compacto ? "truncate" : "break-words"}`}>{item.titulo || "Sem título"}</span>
      {!compacto && modo === "cards" && item.tipo === "nota" && item.preview && <span className="mt-1 block line-clamp-2 text-text-secondary">{item.preview}</span>}
      {!compacto && campos.length > 0 && <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">{campos.map((campo) => {
        const valor = valorDoCampo(item, campo);
        return valor ? <span key={campo}><span className="font-medium">{CAMPOS_VISAO[campo]}</span> {valor}</span> : null;
      })}</span>}
    </button>;
    const arrastaPorPonteiro = blocos && desktop && !compacto;
    return <div key={chave} {...(arrastaPorPonteiro ? { "data-cartao-quadro": item.id, onPointerDown: (e: PonteiroReact<HTMLElement>) => iniciarArrasteCartao(e, item) } : {})} className={`min-w-0 ${estiloBoard && !compacto && !duasColunas ? (blocos ? "mb-2.5 break-inside-avoid" : "mb-3 break-inside-avoid") : ""}`}>
    {compacto ? botao : envolver(item, botao, false, false, blocos ? "coluna" : modo === "lista" ? "linha" : item.tipo === "nota" && (modo === "grade" || estiloBoard) ? "nota" : modo === "grade" || estiloBoard)}

    </div>;
  }

  if (modo === "calendario" || modo === "linha-do-tempo") {
    const porDia = new Map<string, FeedItem[]>();
    for (const item of itens) {
      const dia = diaDoItem(item, campoData);
      const anteriores = porDia.get(dia);
      if (anteriores) anteriores.push(item);
      else porDia.set(dia, [item]);
    }
    const semData = porDia.get("") ?? [];
    if (modo === "linha-do-tempo" && !desktop) {
      return <div className="space-y-4">{[...porDia.keys()].filter(Boolean).sort().concat(semData.length ? [""] : []).map((dia) =>
        <section key={dia} className="border-l-2 border-border pl-3">
          <h3 className="mb-2 text-sm font-semibold text-text-primary">{rotuloDia(dia)}</h3>
          <div className="space-y-2">{porDia.get(dia)?.map((item) => cartao(item))}</div>
        </section>)}</div>;
    }
    const primeiro = new Date(mes.getFullYear(), mes.getMonth(), 1);
    const quantidade = new Date(mes.getFullYear(), mes.getMonth() + 1, 0).getDate();
    const segunda = lerPreferenciasAplicativo().semanaComecaSegunda;
    const inicio = (primeiro.getDay() + (segunda ? 6 : 0)) % 7;
    function navegar(deslocamento: number) {
      const proximo = new Date(mes.getFullYear(), mes.getMonth() + deslocamento, 1);
      setMes(proximo);
      setDiaAtivo(diaLocal(proximo));
    }
    const navegacao = <div className="mb-3 flex items-center gap-2">
        <button type="button" aria-label="Mês anterior" onClick={() => navegar(-1)} className="rounded-lg p-2 hover:bg-surface-2"><ChevronLeft size={18} /></button>
        <h3 className="text-sm font-semibold capitalize text-text-primary">{nomeDoMes(mes)}</h3>
        <button type="button" aria-label="Próximo mês" onClick={() => navegar(1)} className="rounded-lg p-2 hover:bg-surface-2"><ChevronRight size={18} /></button>
        <button type="button" onClick={() => { const hoje = new Date(); setMes(new Date(hoje.getFullYear(), hoje.getMonth(), 1)); setDiaAtivo(diaLocal(hoje)); }} className="rounded-lg px-3 py-2 text-sm hover:bg-surface-2">Hoje</button>
      </div>;
    const listaSemData = semData.length > 0 && <details className="mt-4"><summary className="cursor-pointer text-sm text-text-secondary">Sem data ({semData.length})</summary><div className="mt-2 space-y-2">{semData.map((item) => cartao(item))}</div></details>;
    if (modo === "linha-do-tempo") {
      const mesIso = diaLocal(primeiro).slice(0, 7);
      const dias = [...porDia.keys()].filter((dia) => dia.startsWith(mesIso)).sort();
      const modelo = `repeat(${quantidade}, minmax(36px, 1fr))`;
      return <section aria-label="Linha do tempo da visualização">
        {navegacao}
        <div className="overflow-x-auto rounded-lg border border-border bg-surface-1">
          <div className="grid w-full min-w-max border-b border-border" style={{ gridTemplateColumns: modelo }}>
            {Array.from({ length: quantidade }, (_, indice) => <span key={indice} className="px-2 py-1 text-center text-xs text-text-muted">{indice + 1}</span>)}
          </div>
          {dias.flatMap((dia) => (porDia.get(dia) ?? []).map((item) =>
            <div key={`${item.tipo}:${item.id}`} className="grid w-full min-w-max items-center border-b border-border py-1 last:border-b-0" style={{ gridTemplateColumns: modelo }}>
              <div className="min-w-0 pr-1" style={{ gridColumn: `${Number(dia.slice(-2))} / -1` }}>{cartao(item, true)}</div>
            </div>))}
        </div>
        {!dias.length && <p className="py-3 text-sm text-text-muted">Nenhum item neste mês.</p>}
        {listaSemData}
      </section>;
    }
    return <section aria-label="Calendário da visualização">
      {navegacao}
      <div className="grid grid-cols-7 overflow-hidden rounded-xl border border-border bg-surface-1">
        {(segunda ? ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"] : ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"]).map((dia) => <span key={dia} className="p-2 text-center text-xs text-text-muted">{dia}</span>)}
        {Array.from({ length: Math.ceil((inicio + quantidade) / 7) * 7 }, (_, indice) => {
          const numero = indice - inicio + 1;
          if (numero < 1 || numero > quantidade) return <span key={indice} className="border-t border-border bg-surface-2" />;
          const dia = diaLocal(new Date(mes.getFullYear(), mes.getMonth(), numero));
          const eventos = porDia.get(dia) ?? [];
          return <div key={indice} className={`min-w-0 border-t border-border p-1 ${desktop ? "min-h-20" : ""} ${diaAtivo === dia ? "bg-surface-2" : ""}`}>
            <button type="button" aria-label={`${rotuloDia(dia)}, ${eventos.length} itens`} aria-pressed={diaAtivo === dia} onClick={() => setDiaAtivo(dia)} className="flex min-h-8 w-full items-center justify-center gap-1 rounded-md text-xs hover:bg-surface-3">
              {numero}{eventos.length > 0 && <span aria-hidden className="rounded-full bg-steel-500 px-1 text-white">{eventos.length}</span>}
            </button>
            {desktop && <div className="space-y-1">{eventos.slice(0, 2).map((item) => cartao(item, true))}</div>}
          </div>;
        })}
      </div>
      <h4 className="mb-2 mt-3 text-sm font-medium text-text-primary">{rotuloDia(diaAtivo)}</h4>
      <div className="space-y-2">{porDia.get(diaAtivo)?.map((item) => cartao(item)) ?? <p className="text-sm text-text-muted">Nenhum item neste dia.</p>}</div>
      {listaSemData}
    </section>;
  }

  if (modo === "grafico") {
    const maior = Math.max(1, ...grupos.map((grupo) => grupo.itens.length));
    return <div className="space-y-2">{grupos.map((grupo) => <details key={grupo.chave} className="rounded-lg border border-border bg-surface-1 p-3">
      <summary className="cursor-pointer text-sm text-text-primary">{agrupar ? grupo.nome : "Total"} · {grupo.itens.length}
        <span aria-hidden className="mt-2 block h-2 rounded-full bg-surface-3"><span className="block h-full rounded-full bg-steel-500" style={{ width: `${grupo.itens.length / maior * 100}%` }} /></span>
      </summary><div className="mt-2 space-y-2">{grupo.itens.map((item) => cartao(item))}</div>
    </details>)}</div>;
  }

  // Colunas vazias não aparecem; para levar uma tarefa a um status ou prioridade sem cartões, o menu "…" do cartão tem "Mover para".
  const gruposExibidos = moverPor ? destinos.map(({ nome }) => grupos.find((grupo) => grupo.chave === nome)).filter((grupo): grupo is NonNullable<typeof grupo> => !!grupo && grupo.itens.length > 0) : grupos;
  const gruposBase = blocos && desktop && ordemColunas.length
    ? [...gruposExibidos].sort((a, b) => { const ia = ordemColunas.indexOf(a.chave); const ib = ordemColunas.indexOf(b.chave); return (ia < 0 ? 1e6 : ia) - (ib < 0 ? 1e6 : ib); })
    : gruposExibidos;
  const gruposOrdenados = blocos && desktop ? gruposBase.map((grupo) => ({ ...grupo, itens: ordenarCartoes(grupo.chave, grupo.itens) })) : gruposBase;
  const chavesAtuais = gruposOrdenados.map((grupo) => grupo.chave);
  return <div ref={trilhoQuadro} className={mosaico ? "grid items-start gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]" : quadro && desktop ? "flex items-start gap-3 overflow-x-auto pb-2" : "space-y-3"}>{gruposOrdenados.map((grupo, posicao) => {
    const ac = arrasteColuna;
    const arrastada = ac?.origem === posicao;
    const alvoMosaico = !mosaico || !ac || arrastada ? null
      : ac.origem < posicao && posicao <= ac.destino ? ac.caixas[posicao - 1]
      : ac.destino <= posicao && posicao < ac.origem ? ac.caixas[posicao + 1] : null;
    const deslocamentoMosaico = !mosaico || !ac ? null : arrastada ? { x: ac.dx, y: ac.dy } : alvoMosaico ? { x: alvoMosaico.left - ac.caixas[posicao].left, y: alvoMosaico.top - ac.caixas[posicao].top } : null;
    const deslocamento = !ac ? 0 : arrastada ? ac.dx
      : ac.origem < posicao && posicao <= ac.destino ? -(ac.larguras[ac.origem] + 12)
      : ac.destino <= posicao && posicao < ac.origem ? ac.larguras[ac.origem] + 12 : 0;
    return <section key={grupo.chave} data-coluna-quadro={grupo.chave} onDragOver={moverPor ? (evento) => {
      if (evento.dataTransfer.types.includes("text/ecos-tarefa")) evento.preventDefault();
    } : undefined} onDrop={moverPor ? (evento) => {
      const id = evento.dataTransfer.getData("text/ecos-tarefa");
      if (id) { evento.preventDefault(); void mover(id, grupo.chave); }
    } : undefined} style={mosaico && desktop ? { transform: deslocamentoMosaico ? `translate(${deslocamentoMosaico.x}px, ${deslocamentoMosaico.y}px)` : undefined, willChange: ac ? "transform" : undefined } : quadro && desktop ? { transform: ac && deslocamento ? `translateX(${deslocamento}px)` : undefined, willChange: ac ? "transform" : undefined, ...(gruposOrdenados.length <= 3 ? { flex: "1 1 0", minWidth: 0 } : { width: "calc((100% - 1.5rem) / 3)" }) } : undefined} className={blocos ? `relative min-w-0 rounded-xl bg-surface-2/70 p-2.5 ${desktop && !mosaico ? "shrink-0" : ""} ${alvoCartao === grupo.chave ? "ring-2 ring-cyan/40" : ""} ${ac ? (arrastada ? `z-20 shadow-nav ${ac.assentando ? "transition-transform duration-200 ease-out" : ""}` : "transition-[transform,opacity] duration-200 ease-out opacity-70 motion-reduce:transition-none") : ""}` : undefined}>
      {(agrupar || blocos) && (blocos
        ? <h3 className="mb-2.5 flex items-center gap-2 px-1 text-sm font-medium text-text-primary">{desktop && gruposOrdenados.length > 1 && <button type="button" data-alca-coluna aria-label={`Arrastar a coluna ${grupo.nome} (ou use as setas)`} title="Arraste para mudar a ordem das colunas" onPointerDown={(e) => iniciarArrasteColuna(e, posicao)} onPointerMove={moverArrasteColuna} onPointerUp={(e) => encerrarArrasteColuna(e, true)} onPointerCancel={(e) => encerrarArrasteColuna(e, false)} onKeyDown={(e) => teclarColuna(e, chavesAtuais, posicao)} className={`-ml-1 flex size-5 shrink-0 touch-none items-center justify-center rounded text-text-muted hover:bg-surface-3 hover:text-text-primary ${arrastada ? "cursor-grabbing" : "cursor-grab"}`}><GripVertical size={14} strokeWidth={1.75} /></button>}{agrupar === "prioridade" && PONTO_GRUPO[grupo.nome]
          ? <Flag aria-hidden size={14} strokeWidth={1.75} style={{ color: PONTO_GRUPO[grupo.nome] }} />
          : <span aria-hidden className="size-2 rounded-full" style={{ background: PONTO_GRUPO[grupo.nome] ?? "rgb(140 140 140)" }} />}{agrupar === "prioridade" && PONTO_GRUPO[grupo.nome] ? `Prioridade ${grupo.nome.toLowerCase()}` : agrupar ? grupo.nome : "Todos"} <span className="text-xs font-normal text-text-muted">{grupo.itens.length}</span></h3>
        : <h3 className="mb-2 text-sm font-semibold text-text-primary">{agrupar ? grupo.nome : "Todos"} <span className="font-normal text-text-muted">{grupo.itens.length}</span></h3>)}
      {modo === "tabela" ? tabela(grupo.itens) : duasColunas ? <ColunasGrade filhos={grupo.itens.map((item) => cartao(item))} /> : <div className={modo === "grade" ? "grid gap-3" : estiloBoard ? "" : modo === "lista" ? "space-y-0.5" : "space-y-2"} style={modo === "grade" ? { gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" } : blocos ? (desktop ? { columnWidth: "13rem", columnGap: "0.625rem" } : undefined) : estiloBoard ? { columnWidth: "230px", columnGap: "0.75rem" } : undefined}>{grupo.itens.map((item) => cartao(item))}</div>}
    </section>;
  })}{blocos && desktop && <div ref={linhaInsercao} aria-hidden className="pointer-events-none fixed left-0 top-0 z-[999] hidden h-0.5 rounded-full bg-cyan" />}</div>;
}
