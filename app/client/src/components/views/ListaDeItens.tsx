import { avisar } from "@/lib/toast";
import { avisarComDesfazer } from "@/lib/desfazer";
import { ArvorePastas } from "@/components/common/ArvorePastas";
import { BarraSelecao } from "@/components/common/BarraSelecao";
import { NoteCard } from "@/components/cards/NoteCard";
import { NoteListRow } from "@/components/cards/NoteListRow";
import { TaskCard } from "@/components/cards/TaskCard";
import { TaskListRow } from "@/components/cards/TaskListRow";
import { modoEfetivo, type ModoVisualizacao } from "@/components/common/ViewModeToggle";
import { useIsDesktop } from "@/lib/use-viewport";
import type { FeedItem, Tarefa } from "@/lib/types";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useJanelaRender } from "@/lib/use-janela-render";
import { Check, ChevronDown, Flag, FolderInput, Loader2, Trash2, Users, X } from "lucide-react";
import { equipes, pastas, tarefas, notas } from "@/lib/api";
import { useRefreshBus } from "@/lib/refresh-bus";
import { GradeItens } from "./GradeItens";
import { TIPOS, VisualizacoesPersonalizadas } from "./VisualizacoesPersonalizadas";
import { LayoutVisualizacao } from "./LayoutVisualizacao";
import { MenuSegurar, type AlvoSegurar } from "./MenuSegurar";
import { useMenuDoItem } from "./MenuDoItem";
import { aplicaEscopoDePastas, aplicaRegrasDaVisao, modoDaVisualizacao, ordenarVisualizacoes, visualizacoesDaConta, type LayoutVisao, type VisualizacaoPersonalizada } from "@/lib/visualizacoes";
import { lerPreferenciasAplicativo, salvarPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { BarraFiltros } from "./filtros/BarraFiltros";
import { canonicaTag } from "@/lib/tags";
import { chaveDoDono, ESTADO_VAZIO, estadoInicial, filtrar, ordenarComDirecao, pastaDoItem, type EstadoFiltros, type Ordem } from "./filtros/modelo";
import { TabelaItens } from "./TabelaItens";
import { AgrupadaItens, KanbanItens, MatrizItens } from "./VisoesTarefas";
import { publicarTarefasDoSlide } from "@/lib/lista-tarefas-slide";
import { comStatusOtimista, definirStatusOtimista, reconciliarStatusOtimista, useStatusOtimista } from "@/lib/status-otimista";

import { mensagemDeErro } from "@/lib/erros";
interface Props {
  itens: FeedItem[];
  /** Pasta aberta na tela ("" = raiz): o escopo de pastas da Visão é medido a partir dela. Os itens devem vir de todas as pastas. */
  pastaBase?: string;
  conta?: string;
  abasEditaveis?: boolean;
  /** Desktop: a lista ocupa o resto da altura e só o corpo da visualização rola (o pai precisa ser uma coluna flex de altura fixa). */
  rolagemPropria?: boolean;
  modo: ModoVisualizacao;
  /** Identifica a tela para guardar as larguras das colunas da tabela. */
  chave: string;
  /** A tabela mostra "Criada" — só onde a data de criação é confiável (não vem do feed). */
  mostrarCriada?: boolean;
  /** A tabela mostra o motivo do ranking — só faz sentido no Feed, onde ele é real. */
  mostrarMotivo?: boolean;
  /** Em telas de pasta, o filtro é renderizado no cabeçalho da própria pasta. */
  exibirFiltros?: boolean;
  /** Onde guardar filtros e ordenação (padrão: `chave`). Pastas usam o caminho para cada uma lembrar os seus. */
  chaveFiltros?: string;
  /** Origem das pastas exibidas no filtro. O Feed aceita ambas; telas específicas não as intercalam. */
  tipoPastas?: "nota" | "tarefa" | "ambos";
  /** Checkbox de seleção e ações em lote. O Feed desliga. */
  selecionavel?: boolean;
  /** Lupa ao lado de "Ordenar" (vira barra de pesquisa). A busca vale só para esta lista e fica junto dos filtros dela. */
  pesquisavel?: boolean;
  /** Texto do campo de busca, ex.: "Pesquisar em Trabalho…". */
  placeholderBusca?: string;
  /** Seletor de visualização (ou similar) à direita da barra de filtros. */
  acaoDireita?: React.ReactNode;
  /** Telas de tarefas: no desktop não há Feed; o modo de cards vira tabela. */
  semFeedNoDesktop?: boolean;
}

function lerFiltros(chave: string): EstadoFiltros | null {
  try {
    const bruto = JSON.parse(localStorage.getItem(`ecos:filtros3:${chave}`) ?? "null");
    return bruto && typeof bruto.status === "string" && typeof bruto.equipe === "string" ? { ...ESTADO_VAZIO, ...bruto } : null;
  } catch { return null; }
}

/** Uma lista de notas e/ou tarefas em qualquer das visualizações: feed (cards), lista compacta, tabela ou grade. */
export function ListaDeItens(props: Props) {
  return <ListaDeItensNoContexto key={`${props.conta ?? ""}:${props.chaveFiltros ?? props.chave}`} {...props} />;
}

function ListaDeItensNoContexto({ itens: itensDoServidor, modo, chave, mostrarCriada, mostrarMotivo, exibirFiltros = true, chaveFiltros, tipoPastas = "ambos", selecionavel = true, pesquisavel = false, placeholderBusca, acaoDireita, semFeedNoDesktop = false, conta, abasEditaveis, rolagemPropria = false, pastaBase = "" }: Props) {
  const sobrepostos = useStatusOtimista();
  useEffect(() => { reconciliarStatusOtimista(itensDoServidor); }, [itensDoServidor]);
  const chaveDosFiltros = chaveFiltros ?? chave;
  const desktop = useIsDesktop();
  const contexto = abasEditaveis && (chave === "notas" || chave === "tarefas") ? chave : null;
  const [visualizacoes, setVisualizacoes] = useState(() => visualizacoesDaConta(lerPreferenciasAplicativo()));
  // A visualização escolhida vale para todas as pastas (por conta e tipo: notas ou tarefas), e sobrevive a recarregar a página.
  const chaveSelecao = `ecos:visualizacao-personalizada:${conta ?? ""}:${contexto ?? chaveDosFiltros}`;
  const [idVisualizacao, setIdVisualizacao] = useState<string | null>(() => { try { return localStorage.getItem(chaveSelecao); } catch { return null; } });
  const visoesDoContexto = visualizacoes.filter((v) => v.contexto === contexto);
  const efetivo = modoEfetivo(modo, desktop, semFeedNoDesktop);
  const visualizacaoAtiva = visoesDoContexto.find((v) => v.id === idVisualizacao)
    ?? visoesDoContexto.find((v) => v.id === `inicial:${contexto}:${efetivo}`)
    ?? ordenarVisualizacoes(visoesDoContexto)[0]?.visao;
  const itens = useMemo(() => comStatusOtimista(itensDoServidor, sobrepostos) as FeedItem[], [itensDoServidor, sobrepostos]);
  const [modosLocais, setModosLocais] = useState<Record<string, LayoutVisao>>(() => {
    try { return JSON.parse(localStorage.getItem(`ecos:layout-local:${conta ?? ""}`) ?? "{}") ?? {}; }
    catch { return {}; }
  });
  const chaveModoLocal = `${visualizacaoAtiva?.id}:${desktop ? "desktop" : "mobile"}`;
  const modoLocal = TIPOS.find((tipo) => tipo.valor === modosLocais[chaveModoLocal] && (!tipo.tarefas || contexto === "tarefas"))?.valor;
  const layout = visualizacaoAtiva ? modoLocal ?? modoDaVisualizacao(visualizacaoAtiva, desktop) : efetivo;
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [pastasDisponiveis, setPastasDisponiveis] = useState<{ caminho: string; nome: string }[]>([]);
  const [menuMoverAberto, setMenuMoverAberto] = useState(false);
  const [menuPrioridadeAberto, setMenuPrioridadeAberto] = useState(false);
  const [menuEquipeAberto, setMenuEquipeAberto] = useState(false);
  const [equipesDisponiveis, setEquipesDisponiveis] = useState<{ id: string; nome: string }[]>([]);
  // Concluídas não poluem a visão operacional; ficam a um clique de distância no filtro de status.
  const temTarefas = tipoPastas === "tarefa" || itens.some((item) => item.tipo === "tarefa");
  const [estadoFiltros, setEstadoFiltros] = useState<EstadoFiltros>(() => visualizacaoAtiva?.filtros ?? (exibirFiltros ? lerFiltros(chaveDosFiltros) : null) ?? (exibirFiltros ? estadoInicial(temTarefas) : ESTADO_VAZIO));
  const filtrosDaVisualizacao = JSON.stringify(visualizacaoAtiva?.filtros ?? null);

  useEffect(() => {
    const atualizar = () => setVisualizacoes(visualizacoesDaConta(lerPreferenciasAplicativo()));
    window.addEventListener("ecos:preferencias-aplicativo", atualizar);
    return () => window.removeEventListener("ecos:preferencias-aplicativo", atualizar);
  }, []);

  function selecionarVisualizacao(id: string | null) {
    const escolhida = visualizacoesDaConta(lerPreferenciasAplicativo()).find((v) => v.id === id && v.contexto === contexto);
    setIdVisualizacao(escolhida?.id ?? null);
    try { if (escolhida) localStorage.setItem(chaveSelecao, escolhida.id); else localStorage.removeItem(chaveSelecao); } catch { /* sem armazenamento */ }
    setEstadoFiltros(escolhida?.filtros ?? lerFiltros(chaveDosFiltros) ?? estadoInicial(temTarefas));
  }
  function salvarVisualizacao(v: VisualizacaoPersonalizada) {
    const prefs = lerPreferenciasAplicativo();
    const anteriores = visualizacoesDaConta(prefs);
    salvarPreferenciasAplicativo({ ...prefs, visualizacoesIniciadas: true, visualizacoes: anteriores.some((item) => item.id === v.id) ? anteriores.map((item) => item.id === v.id ? v : item) : [...anteriores, v] });
  }
  function excluirVisualizacao(id: string) {
    const prefs = lerPreferenciasAplicativo();
    salvarPreferenciasAplicativo({ ...prefs, visualizacoesIniciadas: true, visualizacoes: visualizacoesDaConta(prefs).filter((v) => v.id !== id) });
  }
  useEffect(() => {
    if (visualizacaoAtiva) setEstadoFiltros(visualizacaoAtiva.filtros);
  }, [visualizacaoAtiva?.id, filtrosDaVisualizacao]);
  const [processando, setProcessando] = useState(false);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const ancora = useRef<string | null>(null);
  const { notificar } = useRefreshBus();
  const chaveDo = (item: FeedItem) => `${item.tipo}:${item.id}`;
  const itensVisiveis = useMemo(() => exibirFiltros
    ? ordenarComDirecao(filtrar(aplicaEscopoDePastas(itens, visualizacaoAtiva?.escopoPastas, pastaBase), estadoFiltros).filter((item) => aplicaRegrasDaVisao(item, visualizacaoAtiva)), estadoFiltros.ordem, estadoFiltros.ordemDirecao)
    : itens, [exibirFiltros, itens, estadoFiltros, visualizacaoAtiva, pastaBase]);
  const [itensAnimados, setItensAnimados] = useState<FeedItem[]>(itensVisiveis);
  const [saindo, setSaindo] = useState<Set<string>>(new Set());
  const [entrando, setEntrando] = useState<Set<string>>(new Set());
  const assinaturaVisivel = itensVisiveis.map(chaveDo).join("|");
  const itensSelecionados = itensVisiveis.filter((item) => selecionados.has(chaveDo(item)));
  const tarefasSelecionadas = itensSelecionados.filter((item) => item.tipo === "tarefa");

  useEffect(() => {
    const proximos = new Set(itensVisiveis.map(chaveDo));
    const anteriores = new Set(itensAnimados.map(chaveDo));
    const removidos = itensAnimados.filter((item) => !proximos.has(chaveDo(item)));
    const novos = itensVisiveis.filter((item) => !anteriores.has(chaveDo(item))).map(chaveDo);
    if (!removidos.length && !novos.length) {
      if (itensAnimados.map(chaveDo).join("|") !== assinaturaVisivel) setItensAnimados(itensVisiveis);
      return;
    }
    setEntrando(new Set(novos));
    setSaindo(new Set(removidos.map(chaveDo)));
    setItensAnimados([...itensVisiveis, ...removidos]);
    const timer = window.setTimeout(() => { setItensAnimados(itensVisiveis); setSaindo(new Set()); setEntrando(new Set()); }, 190);
    return () => window.clearTimeout(timer);
  }, [assinaturaVisivel]);

  useEffect(() => { if (!contexto) try { localStorage.setItem(`ecos:filtros3:${chaveDosFiltros}`, JSON.stringify(estadoFiltros)); } catch { /* cache indisponível */ } }, [chaveDosFiltros, estadoFiltros, contexto]);

  useEffect(() => {
    let ativo = true;
    const tipos = tipoPastas === "ambos" ? (["nota", "tarefa"] as const) : [tipoPastas];
    Promise.all(tipos.map((tipo) => pastas.listar({ recursivo: true, tipo }))).then((respostas) => {
      if (!ativo) return;
      const porCaminho = new Map<string, { caminho: string; nome: string }>();
      respostas.flatMap((resposta) => resposta.subpastas).forEach((pasta) => porCaminho.set(pasta.caminho, pasta));
      setPastasDisponiveis([...porCaminho.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")));
    }).catch(() => { if (ativo) setPastasDisponiveis([]); });
    return () => { ativo = false; };
  }, [tipoPastas]);
  useEffect(() => { equipes.listarMinhas().then(setEquipesDisponiveis).catch(() => setEquipesDisponiveis([])); }, []);

  /**
   * Otimista (mover, prioridade e equipe): o menu fecha e a seleção some na hora; o servidor recebe os pedidos em segundo
   * plano, um de cada vez (cada atualização reindexa a árvore; em paralelo as reindexações se anulariam), e a lista
   * recarrega quando ele confirma. Se algum falhar, o aviso diz e a lista recarrega com o que realmente aconteceu.
   */
  function emSegundoPlano(fazer: () => Promise<void>, falha: string) {
    setSelecionados(new Set()); ancora.current = null; setErroAcao(null);
    setMenuMoverAberto(false); setMenuPrioridadeAberto(false); setMenuEquipeAberto(false);
    setProcessando(true);
    void fazer().catch((e) => { setErroAcao(mensagemDeErro(e, falha)); notificar(); }).finally(() => setProcessando(false));
  }
  function moverSelecionados(pasta: string | null) {
    if (!itensSelecionados.length) return;
    const alvo = [...itensSelecionados];
    const anteriores = alvo.map((item) => ({ item, pasta: pastaDoItem(item) }));
    emSegundoPlano(async () => {
      for (const item of alvo) {
        if (item.tipo === "nota") await notas.atualizar(item.id, { pasta: pasta ?? "" });
        else await tarefas.atualizar(item.id, { pasta: pasta ?? "" });
      }
      notificar();
      avisarComDesfazer(
        `${anteriores.length === 1 ? "Item movido" : `${anteriores.length} itens movidos`}.`,
        async () => {
          for (const { item, pasta: antiga } of anteriores) {
            if (item.tipo === "nota") await notas.atualizar(item.id, { pasta: antiga ?? "" });
            else await tarefas.atualizar(item.id, { pasta: antiga ?? "" });
          }
        },
        { aoDesfazer: notificar, sucesso: "Movimento desfeito." },
      );
    }, "Não foi possível mover os itens selecionados.");
  }
  function alterarPrioridade(prioridade: "baixa" | "media" | "alta") {
    if (!tarefasSelecionadas.length) return;
    const alvo = [...tarefasSelecionadas];
    emSegundoPlano(async () => {
      for (const item of alvo) await tarefas.atualizar(item.id, { prioridade });
      notificar();
      avisar("Prioridade alterada.", "sucesso");
    }, "Não foi possível alterar a prioridade.");
  }
  function mudarEquipe(espaco: string) {
    if (!itensSelecionados.length) return;
    const alvo = [...itensSelecionados];
    emSegundoPlano(async () => {
      for (const item of alvo) {
        if (item.tipo === "nota") await notas.atualizar(item.id, { espaco });
        else await tarefas.atualizar(item.id, { espaco });
      }
      notificar();
      avisar("Equipe alterada.", "sucesso");
    }, "Não foi possível alterar a equipe.");
  }
  /** Otimista: as tarefas já aparecem concluídas e a seleção some; o servidor é avisado em segundo plano e, se falhar, tudo volta. */
  function concluirSelecionadas() {
    if (!tarefasSelecionadas.length) return;
    const concluidas = [...tarefasSelecionadas];
    const ids = concluidas.map((item) => item.id);
    setErroAcao(null);
    const reverter = definirStatusOtimista(ids, "concluida");
    setSelecionados(new Set()); ancora.current = null;
    void (async () => {
      try {
        for (const item of concluidas) await tarefas.atualizarStatus(item.id, "concluida");
        notificar();
        avisarComDesfazer(
          concluidas.length === 1 ? "Tarefa concluída." : `${concluidas.length} tarefas concluídas.`,
          async () => { for (const item of concluidas) await tarefas.atualizarStatus(item.id, "pendente"); },
          { aoDesfazer: () => { definirStatusOtimista(ids, "pendente"); notificar(); }, sucesso: concluidas.length === 1 ? "Tarefa reaberta." : "Tarefas reabertas." },
        );
      } catch (e) { reverter(); setErroAcao(mensagemDeErro(e, "Não foi possível concluir as tarefas.")); notificar(); }
    })();
  }

  function selecionar(e: MouseEvent, item: FeedItem, ordem = itensVisiveis) {
    if (e.button === 1) return false; // clique do meio abre em guia: nunca mexe na seleção
    const controle = (e.target as HTMLElement).closest("[data-ecos-selection-control]");
    // Com a seleção já ativa, um toque/clique no item o alterna (como na galeria do celular).
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !controle && selecionados.size === 0) return false;
    e.preventDefault();
    e.stopPropagation();
    const chaveItem = chaveDo(item);
    setSelecionados((anteriores) => {
      const proximos = new Set(anteriores);
      if (e.shiftKey && ancora.current) {
        const inicio = ordem.findIndex((candidato) => chaveDo(candidato) === ancora.current);
        const fim = ordem.findIndex((candidato) => chaveDo(candidato) === chaveItem);
        if (inicio >= 0 && fim >= 0) ordem.slice(Math.min(inicio, fim), Math.max(inicio, fim) + 1).forEach((candidato) => proximos.add(chaveDo(candidato)));
        else proximos.add(chaveItem);
      } else if (proximos.has(chaveItem)) proximos.delete(chaveItem);
      else proximos.add(chaveItem);
      return proximos;
    });
    if (!e.shiftKey) ancora.current = chaveItem;
    return true;
  }
  /** Pressionar e segurar (toque) seleciona o item e liga o modo de seleção; o clique que vem logo depois é engolido. */
  const pressao = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const engolirClique = useRef(false);
  function alternar(item: FeedItem) {
    const chaveItem = chaveDo(item);
    setSelecionados((anteriores) => { const proximos = new Set(anteriores); if (proximos.has(chaveItem)) proximos.delete(chaveItem); else proximos.add(chaveItem); return proximos; });
    ancora.current = chaveItem;
  }
  function soltarPressao() { if (pressao.current) { window.clearTimeout(pressao.current.timer); pressao.current = null; } }
  // Celular: segurar abre o menu em pílulas (não há seleção múltipla no toque).
  const [segurado, setSegurado] = useState<{ item: FeedItem; alvo: AlvoSegurar } | null>(null);
  function segurar(elemento: HTMLElement, item: FeedItem) {
    soltarPressao();
    engolirClique.current = true;
    navigator.vibrate?.(15);
    // Com a seleção ligada, segurar só marca ou desmarca.
    if (selecionados.size > 0) { alternar(item); return; }
    setSegurado({ item, alvo: { elemento, rect: elemento.getBoundingClientRect() } });
  }
  function aoPressionar(e: React.PointerEvent, item: FeedItem) {
    engolirClique.current = false;
    if ((e.pointerType !== "touch" && (desktop || e.pointerType !== "pen")) || (e.target as HTMLElement).closest("[data-ecos-selection-control]")) return;
    soltarPressao();
    const elemento = e.currentTarget as HTMLElement;
    const timer = window.setTimeout(() => {
      pressao.current = null;
      if (!desktop) { segurar(elemento, item); return; }
      engolirClique.current = true;
      navigator.vibrate?.(15);
      alternar(item);
    }, 450);
    pressao.current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer };
  }
  function aoMoverPressao(e: React.PointerEvent) {
    const p = pressao.current;
    if (p && p.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) soltarPressao();
  }
  const modoSelecao = selecionados.size > 0;
  const menuDoItem = useMenuDoItem(itensVisiveis, selecionados);
  const aoClicarDireito = (e: React.MouseEvent, item: FeedItem) => { e.preventDefault(); if (engolirClique.current) return; if (!desktop) segurar(e.currentTarget as HTMLElement, item); else menuDoItem.abrirEm(item, e.clientX, e.clientY); };
  const menuSegurado = segurado && <MenuSegurar alvo={segurado.alvo} desfocar={chave === "feed"} aoFechar={() => setSegurado(null)}
    itens={[
      ...menuDoItem.itensDoMenu(segurado.item).filter((opcao) => !opcao.rotulo.startsWith("Abrir em ")),
      ...(selecionavel ? [{ rotulo: "Selecionar", icone: Check, acao: () => alternar(segurado.item) }] : []),
    ]} />;
  const selecionado = (item: FeedItem) => selecionados.has(chaveDo(item));
  const envolver = (item: FeedItem, filho: React.ReactNode, estaSaindo = false, estaEntrando = false, naGrade: boolean | "coluna" | "linha" | "nota" = false) => !selecionavel ? <div key={`${item.tipo}-${item.id}`} onPointerDown={desktop ? undefined : (e) => aoPressionar(e, item)} onPointerMove={aoMoverPressao} onPointerUp={soltarPressao} onPointerCancel={soltarPressao} onClickCapture={(e) => { if (engolirClique.current) { engolirClique.current = false; e.preventDefault(); e.stopPropagation(); } }} onContextMenu={(e) => aoClicarDireito(e, item)} className={`[@media(hover:none)]:select-none [-webkit-touch-callout:none] ${estaSaindo ? "ecos-item-sai pointer-events-none" : estaEntrando ? "ecos-item-entra" : ""}`}>{filho}</div> : <div key={`${item.tipo}-${item.id}`} onPointerDown={(e) => aoPressionar(e, item)} onPointerMove={aoMoverPressao} onPointerUp={soltarPressao} onPointerCancel={soltarPressao} onContextMenu={(e) => aoClicarDireito(e, item)} onClickCapture={(e) => { if (engolirClique.current) { engolirClique.current = false; e.preventDefault(); e.stopPropagation(); return; } selecionar(e, item); }} className={`group relative [@media(hover:none)]:select-none [-webkit-touch-callout:none] ${naGrade === "nota" ? "" : naGrade === "linha" ? (modoSelecao ? "[&_[data-icone-linha]]:opacity-0" : "[@media(hover:hover)]:group-hover:[&_[data-icone-linha]]:opacity-0 [@media(hover:hover)]:group-focus-within:[&_[data-icone-linha]]:opacity-0") : naGrade ? (modoSelecao ? "[&_[data-titulo-grade]]:pl-[22px]" : "") : modoSelecao ? "[&>button]:pl-10 [&>article]:pl-10" : "[@media(hover:hover)]:[&>button]:pl-10 [@media(hover:hover)]:[&>article]:pl-10"} ${estaSaindo ? "ecos-item-sai pointer-events-none" : estaEntrando ? "ecos-item-entra" : ""} ${selecionado(item) ? "rounded-card ring-2 ring-steel-400 ring-offset-2 ring-offset-base" : ""}`}>{naGrade !== "nota" && <input data-ecos-selection-control type="checkbox" checked={selecionado(item)} readOnly aria-label={`Selecionar ${item.titulo || "item"}`} className={`absolute z-10 cursor-pointer appearance-none ${naGrade === "linha" ? "left-2 top-1/2 h-4 w-4 -translate-y-1/2 rounded-[5px]" : naGrade ? `${naGrade === "coluna" ? "left-3 top-[13px]" : "left-4 top-[22px]"} h-4 w-4 rounded-[5px]` : "left-3 top-3 h-5 w-5 rounded-md"} border-2 border-text-muted bg-surface-1 shadow-sm transition-all checked:border-steel-400 checked:bg-steel-500 checked:after:block checked:after:pl-[3px] checked:after:text-[13px] checked:after:leading-[15px] checked:after:text-white checked:after:content-['✓'] hover:border-steel-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-steel-400 ${modoSelecao ? "pointer-events-auto opacity-100" : naGrade && naGrade !== "linha" ? "pointer-events-none opacity-0" : "pointer-events-none opacity-0 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:pointer-events-auto [@media(hover:hover)]:group-focus-within:opacity-100"}`} />}{filho}</div>;
  const acoes = <BarraSelecao aberta={itensSelecionados.length > 0} rotulo="Ações para itens selecionados">
    <span className="px-2 text-sm font-medium text-text-primary">{itensSelecionados.length} selecionado{itensSelecionados.length === 1 ? "" : "s"}</span>
    <div className="relative"><button type="button" onClick={() => { setMenuMoverAberto((aberto) => !aberto); setMenuPrioridadeAberto(false); setMenuEquipeAberto(false); }} disabled={processando} className="flex min-h-10 items-center gap-2 rounded-lg bg-surface-2 px-3 text-sm text-text-primary hover:bg-surface-3 disabled:opacity-40"><FolderInput size={16} className="text-steel-300" />Mover<ChevronDown size={15} /></button>{menuMoverAberto && <div role="menu" className="absolute left-0 bottom-full z-30 mb-1 max-h-64 w-56 overflow-y-auto rounded-xl border border-border bg-surface-1 p-1 shadow-nav"><button type="button" role="menuitem" onClick={() => void moverSelecionados(null)} className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2">Sem pasta</button><ArvorePastas opcoes={pastasDisponiveis.map((p) => ({ valor: p.caminho, rotulo: p.nome, pasta: true }))} valores={[]} onSelect={(p) => void moverSelecionados(p)} /></div>}</div>
    <div className="relative"><button type="button" onClick={() => { setMenuEquipeAberto((aberto) => !aberto); setMenuMoverAberto(false); setMenuPrioridadeAberto(false); }} disabled={processando} className="flex min-h-10 items-center gap-2 rounded-lg bg-surface-2 px-3 text-sm text-text-primary hover:bg-surface-3 disabled:opacity-40"><Users size={16} className="text-violet" />Equipe<ChevronDown size={15} /></button>{menuEquipeAberto && <div role="menu" className="absolute left-0 bottom-full z-30 mb-1 max-h-64 w-56 overflow-y-auto rounded-xl border border-border bg-surface-1 p-1 shadow-nav"><button type="button" role="menuitem" onClick={() => void mudarEquipe("pessoal")} className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2">Pessoal</button>{equipesDisponiveis.map((equipe) => <button key={equipe.id} type="button" role="menuitem" onClick={() => void mudarEquipe(`equipe:${equipe.id}`)} className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2">{equipe.nome}</button>)}</div>}</div>
    {tarefasSelecionadas.length > 0 && <><div className="relative"><button type="button" onClick={() => { setMenuPrioridadeAberto((aberto) => !aberto); setMenuMoverAberto(false); }} disabled={processando} className="flex min-h-10 items-center gap-2 rounded-lg bg-surface-2 px-3 text-sm text-text-primary hover:bg-surface-3 disabled:opacity-40"><Flag size={16} className="text-warning" />Prioridade<ChevronDown size={15} /></button>{menuPrioridadeAberto && <div role="menu" className="absolute left-0 bottom-full z-30 mb-1 w-44 rounded-xl border border-border bg-surface-1 p-1 shadow-nav">{(["baixa", "media", "alta"] as const).map((prioridade) => <button key={prioridade} type="button" role="menuitem" onClick={() => void alterarPrioridade(prioridade)} className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm text-text-primary hover:bg-surface-2">{prioridade[0].toUpperCase() + prioridade.slice(1)}</button>)}</div>}</div><button type="button" onClick={concluirSelecionadas} disabled={processando} className="flex min-h-10 items-center gap-2 rounded-lg border border-success px-3 text-sm text-success hover:bg-success hover:text-on-accent disabled:opacity-40"><Check size={16} />Concluir{tarefasSelecionadas.length > 1 ? ` (${tarefasSelecionadas.length})` : ""}</button></>}
    {!desktop && itensSelecionados.length > 0 && <button type="button" onClick={() => menuDoItem.itensDoMenu(itensSelecionados[0]).find((opcao) => opcao.rotulo.startsWith("Excluir"))?.acao()} disabled={processando} className="flex min-h-10 items-center gap-2 rounded-lg bg-surface-2 px-3 text-sm text-error disabled:opacity-40"><Trash2 size={16} />Excluir</button>}
    <button type="button" onClick={() => { setSelecionados(new Set()); ancora.current = null; }} disabled={processando} className="ml-auto flex min-h-10 min-w-10 items-center justify-center rounded-lg text-text-secondary hover:bg-surface-2" aria-label="Limpar seleção"><>{processando ? <Loader2 size={17} className="animate-spin" /> : <X size={17} />}</></button>
    {erroAcao && <p role="alert" className="basis-full px-2 pb-1 text-sm text-error">{erroAcao}</p>}
  </BarraSelecao>;
  // Pastas conhecidas (raiz, vindas do servidor) mais as que aparecem nos próprios itens, inclusive subpastas.
  const pastasDoFiltro = useMemo(() => {
    const porCaminho = new Map(pastasDisponiveis.map((p) => [p.caminho, p]));
    for (const item of itens) {
      const caminho = pastaDoItem(item);
      if (caminho && !porCaminho.has(caminho)) porCaminho.set(caminho, { caminho, nome: caminho.split("/").pop() ?? caminho });
    }
    return [...porCaminho.values()].sort((a, b) => a.caminho.localeCompare(b.caminho, "pt-BR"));
  }, [pastasDisponiveis, itens]);
  const tagsDoFiltro = useMemo(() => {
    const porNome = new Map<string, string>();
    for (const item of itens) {
      for (const tag of item.tags ?? []) {
        const canonica = canonicaTag(tag);
        if (canonica && !porNome.has(canonica)) porNome.set(canonica, canonica);
      }
    }
    return [...porNome.values()].sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
  }, [itens]);
  const donosDoFiltro = useMemo(() => {
    const porChave = new Map<string, { valor: string; nome: string }>();
    for (const item of itens) {
      const valor = chaveDoDono(item);
      if (!porChave.has(valor)) porChave.set(valor, { valor, nome: item.dono.nome });
    }
    return [...porChave.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base" }));
  }, [itens]);
  // Modo Slide (aberto pela janela da tarefa): anda pelas tarefas que esta lista mostra agora, na ordem e com os filtros escolhidos.
  useEffect(() => { if (desktop) publicarTarefasDoSlide(itensVisiveis.filter((item): item is Tarefa => item.tipo === "tarefa")); }, [desktop, assinaturaVisivel]);
  const filtros = <BarraFiltros key={visualizacaoAtiva?.id} estado={estadoFiltros} onChange={setEstadoFiltros} contexto={{ equipes: equipesDisponiveis, pastas: pastasDoFiltro, tags: tagsDoFiltro, donos: donosDoFiltro }} visiveis={itensVisiveis.length} total={itens.length} temTarefas={temTarefas} pesquisavel={pesquisavel || !!contexto} placeholderBusca={placeholderBusca} acaoDireita={acaoDireita} emMenu={!!contexto} base={visualizacaoAtiva?.filtros}
    salvarNaVisualizacao={visualizacaoAtiva && JSON.stringify(estadoFiltros) !== filtrosDaVisualizacao ? () => salvarVisualizacao({ ...visualizacaoAtiva, filtros: estadoFiltros }) : undefined} />;
  const abas = contexto && <VisualizacoesPersonalizadas contexto={contexto} visualizacoes={visoesDoContexto} ativa={visualizacaoAtiva?.id ?? null} modo={visualizacaoAtiva?.modo ?? modo} filtros={visualizacaoAtiva ? estadoFiltros : estadoInicial(temTarefas)} selecionar={selecionarVisualizacao} salvar={salvarVisualizacao} excluir={excluirVisualizacao} modoLocal={modoLocal} temTarefas={temTarefas} contextoFiltros={{ equipes: equipesDisponiveis, pastas: pastasDoFiltro, tags: tagsDoFiltro, donos: donosDoFiltro }} filtro={visualizacaoAtiva ? filtros : undefined} mudarModoLocal={(novo) => {
      const proximos = { ...modosLocais };
      if (novo) proximos[chaveModoLocal] = novo;
      else delete proximos[chaveModoLocal];
      setModosLocais(proximos);
      try { localStorage.setItem(`ecos:layout-local:${conta ?? ""}`, JSON.stringify(proximos)); } catch { /* sem armazenamento */ }
    }} />;
  const cabecalhoFiltros = <>
    {abas}
    {!contexto && filtros}
    {itens.length === 0 && <p className="py-6 text-center text-sm text-text-muted">Nenhum item nesta lista por enquanto.</p>}
    {itens.length > 0 && itensVisiveis.length === 0 && <p className="py-8 text-center text-sm text-text-muted">{estadoFiltros.busca.trim() ? `Nada encontrado para “${estadoFiltros.busca.trim()}”.` : "Nenhum item corresponde aos filtros."}</p>}
  </>;

  const colunaDaOrdem: Record<Ordem, string | null> = { relevancia: null, edicao: "editada", criacao: "criada", titulo: "titulo", prioridade: "prioridade", agenda: "prazo", status: "status", duracao: "duracao", pasta: "pasta", equipe: "equipe", tags: "tags", dono: "dono" };
  const ordemDaColuna: Record<string, Ordem> = { editada: "edicao", criada: "criacao", titulo: "titulo", prioridade: "prioridade", prazo: "agenda", status: "status", duracao: "duracao", pasta: "pasta", equipe: "equipe", tags: "tags", dono: "dono" };
  const ordemTabela = colunaDaOrdem[estadoFiltros.ordem] ? { id: colunaDaOrdem[estadoFiltros.ordem]!, dir: estadoFiltros.ordemDirecao } : null;
  const mudarOrdemTabela = (proxima: { id: string; dir: 1 | -1 } | null) => {
    if (!proxima) setEstadoFiltros((atual) => ({ ...atual, ordem: "relevancia", ordemDirecao: 1 }));
    else {
      const ordem = ordemDaColuna[proxima.id];
      if (ordem) setEstadoFiltros((atual) => ({ ...atual, ordem, ordemDirecao: proxima.dir }));
    }
  };

  // Layouts de ordem linear montam só uma janela que cresce com a rolagem; os que agrupam ou desenham tudo
  // (kanban, quadro, agrupada, matriz, calendário, gráfico) continuam recebendo todos os itens.
  const emJanela = layout === "lista" || layout === "cards" || layout === "grade" || layout === "tabela";
  const janela = useJanelaRender(emJanela ? itensVisiveis.length : 0, `${chaveDosFiltros}|${visualizacaoAtiva?.id ?? ""}|${layout}|${JSON.stringify(estadoFiltros)}`);
  const recortar = <T,>(lista: T[]): T[] => (emJanela && lista.length > janela.limite ? lista.slice(0, janela.limite) : lista);

  if (contexto && !visualizacaoAtiva) return <>{abas}<p className="py-6 text-center text-sm text-text-muted">Crie uma visualização para exibir os itens aqui.</p></>;
  const animarConteudo = (conteudo: React.ReactNode) => visualizacaoAtiva
    ? <div key={`${visualizacaoAtiva.id}:${layout}`} className="ecos-fade-in">{conteudo}</div>
    : conteudo;
  /** Com `rolagemPropria` (desktop), cabeçalho e filtros ficam parados e só o corpo da visualização rola. */
  const montar = (cabecalho: React.ReactNode, corpo: React.ReactNode) => rolagemPropria && desktop
    ? <div className="flex min-h-0 flex-1 flex-col"><div className="shrink-0">{cabecalho}</div><div className="min-h-0 flex-1 overflow-y-auto pb-4 [scrollbar-gutter:stable]">{corpo}</div>{menuDoItem.elemento}</div>
    : <>{cabecalho}{corpo}{menuDoItem.elemento}{menuSegurado}</>;
  if (visualizacaoAtiva && layout !== "matriz") {
    return montar(<>{cabecalhoFiltros}{acoes}</>, animarConteudo(<><LayoutVisualizacao visao={visualizacaoAtiva} modo={layout} itens={recortar(itensVisiveis)} desktop={desktop} selecionados={selecionados} selecionar={selecionar} envolver={envolver} menuItem={menuDoItem} pastaBase={pastaBase}
      tabela={(itens) => <TabelaItens aoClicarDireito={aoClicarDireito} itens={itens} chave={`visao:${visualizacaoAtiva.id}`} campos={visualizacaoAtiva.campos} mostrarCriada={mostrarCriada} ordem={ordemTabela} onOrdemChange={mudarOrdemTabela} selecionados={selecionados} onSelecionar={selecionar} />} />{janela.sentinela}</>));
  }

  if (layout === "tabela") return montar(<>{exibirFiltros && cabecalhoFiltros}{acoes}</>, <><TabelaItens aoClicarDireito={aoClicarDireito} itens={recortar(itensAnimados)} chave={chave} mostrarCriada={mostrarCriada} mostrarMotivo={mostrarMotivo} ordem={ordemTabela} onOrdemChange={mudarOrdemTabela} selecionados={selecionados} onSelecionar={selecionar} saindo={saindo} entrando={entrando} />{janela.sentinela}</>);
  if (layout === "grade" || layout === "board") return montar(<>{exibirFiltros && cabecalhoFiltros}{acoes}</>, <><GradeItens flexivel={layout === "board"} itens={layout === "board" ? itensAnimados : recortar(itensAnimados)} selecionados={selecionados} onSelecionar={selecionar} saindo={saindo} entrando={entrando} />{janela.sentinela}</>);

  if (layout === "kanban") return montar(<>{exibirFiltros && cabecalhoFiltros}{acoes}</>, <><KanbanItens itens={itensAnimados} selecionados={selecionados} onSelecionar={selecionar} saindo={saindo} entrando={entrando} /></>);
  if (layout === "agrupada") return montar(<>{exibirFiltros && cabecalhoFiltros}{acoes}</>, <><AgrupadaItens itens={itensAnimados} selecionados={selecionados} onSelecionar={selecionar} saindo={saindo} entrando={entrando} /></>);
  if (layout === "matriz") return montar(<>{exibirFiltros && cabecalhoFiltros}{acoes}</>, animarConteudo(<MatrizItens itens={itensAnimados} selecionados={selecionados} onSelecionar={selecionar} saindo={saindo} entrando={entrando} />));

  const lista = layout === "lista";
  const renderItem = (item: FeedItem) => {
    const chaveItem = chaveDo(item);
    const conteudo = item.tipo === "nota"
      ? (lista ? <NoteListRow nota={item} /> : <NoteCard nota={item} pastas={pastasDisponiveis} />)
      : lista ? <TaskListRow tarefa={item} /> : <TaskCard tarefa={item} pastas={pastasDisponiveis} />;
    return envolver(item, conteudo, saindo.has(chaveItem), entrando.has(chaveItem));
  };
  // Feed em cards: coluna estreita (leitura confortável em monitor largo) e agrupada por data.
  const montados = recortar(itensAnimados);
  const grupos = lista ? null : agruparPorData(montados, estadoFiltros.ordem);
  return montar(
    <>{exibirFiltros && cabecalhoFiltros}{acoes}</>,
    <div className={lista ? undefined : "mx-auto w-full max-w-[780px]"}><div className={lista ? "flex flex-col gap-2" : "flex flex-col gap-3"}>
      {grupos
        ? grupos.map((grupo) => (
          <section key={grupo.rotulo} className="flex flex-col gap-3">
            {grupo.rotulo && <h3 className="sticky top-0 z-10 -mx-1 bg-base/90 px-1 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-text-muted backdrop-blur">{grupo.rotulo}</h3>}
            {grupo.itens.map(renderItem)}
          </section>
        ))
        : montados.map(renderItem)}
    </div>{janela.sentinela}</div>,
  );
}

const ORDENS_POR_DATA: Ordem[] = ["relevancia", "edicao", "criacao"];
const ROTULO_SEM_DATA = "Sem data";

function rotuloDoDia(iso: string | undefined, agora = new Date()): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return ROTULO_SEM_DATA;
  const inicio = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dias = Math.round((inicio(agora) - inicio(d)) / 86_400_000);
  if (dias <= 0) return "Hoje";
  if (dias === 1) return "Ontem";
  if (dias < 7) return d.toLocaleDateString("pt-BR", { weekday: "long" }).replace(/^./, (c) => c.toUpperCase());
  return d.toLocaleDateString("pt-BR", { day: "numeric", month: "long", ...(d.getFullYear() === agora.getFullYear() ? {} : { year: "numeric" }) });
}

/**
 * Agrupa por dia de edição (ou de criação, se for a ordenação escolhida). Em "relevância" os dias vêm do mais
 * recente para o mais antigo e o ranking do servidor é preservado dentro de cada dia; nas ordenações por data a
 * ordem escolhida (inclusive crescente) é mantida. Outras ordenações não são agrupadas.
 */
function agruparPorData(itens: FeedItem[], ordem: Ordem): { rotulo: string; itens: FeedItem[] }[] | null {
  if (!ORDENS_POR_DATA.includes(ordem)) return null;
  const dataDe = (item: FeedItem) => ordem === "criacao" ? item.criadoEm ?? item.atualizadoEm : item.atualizadoEm ?? item.criadoEm;
  const comDia = itens.map((item, posicao) => ({ item, posicao, iso: dataDe(item), rotulo: rotuloDoDia(dataDe(item)) }));
  if (ordem === "relevancia") {
    const dia = (x: { iso?: string }) => { const t = x.iso ? new Date(x.iso) : null; return t && !Number.isNaN(t.getTime()) ? new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime() : -Infinity; };
    comDia.sort((a, b) => dia(b) - dia(a) || a.posicao - b.posicao);
  }
  const grupos: { rotulo: string; itens: FeedItem[] }[] = [];
  for (const { item, rotulo } of comDia) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo?.rotulo === rotulo) ultimo.itens.push(item);
    else grupos.push({ rotulo, itens: [item] });
  }
  return grupos;
}
