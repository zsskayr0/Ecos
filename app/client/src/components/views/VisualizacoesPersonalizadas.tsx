import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { CalendarDays, ChartNoAxesColumn, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CirclePlus, Columns3, Copy, Grid2x2, LayoutDashboard, LayoutGrid, List, Rows2, ListTree, Pencil, Settings2, Table2, Timer, Trash2, Workflow, X } from "lucide-react";
import { Dialog } from "@/components/common/Dialog";
import { SeletorEcos } from "@/components/common/SeletorEcos";
import type { OpcaoMenu } from "@/components/common/MenuSuspenso";
import { BarraFiltros } from "./filtros/BarraFiltros";
import { GrupoDeslizante } from "@/components/common/GrupoDeslizante";
import { useIsDesktop } from "@/lib/use-viewport";
import { MenuExplorador } from "@/desktop/MenuExplorador";
import { ESTADO_VAZIO, type EstadoFiltros } from "./filtros/modelo";
import { AGRUPAMENTOS, CAMPOS_VISAO, ESCOPOS_PASTAS, type EscopoPastas, DATAS_VISAO, OPERADORES_VISAO, camposDaVisao, camposPadraoDaLista, ordenarVisualizacoes, type AgrupamentoVisao, type CampoVisao, type DataVisao, type LayoutVisao, type RegraVisao, type VisualizacaoPersonalizada } from "@/lib/visualizacoes";

export const TIPOS: { valor: LayoutVisao; nome: string; tarefas?: boolean }[] = [
  { valor: "tabela", nome: "Tabela" }, { valor: "grade", nome: "Grade" }, { valor: "board", nome: "Board" },
  { valor: "matriz", nome: "Matriz", tarefas: true },
  { valor: "cards", nome: "Feed" }, { valor: "lista", nome: "Lista" },
  { valor: "agrupada", nome: "Agrupada", tarefas: true },
  { valor: "calendario", nome: "Calendário" }, { valor: "linha-do-tempo", nome: "Linha do tempo" },
  { valor: "grafico", nome: "Gráfico" },
];
/** Largura máxima do nome de uma visão na aba: duas notas da Grade lado a lado (2 × 240px + o espaço entre elas). */
const LARGURA_MAXIMA_NOME = 492;
const ICONES = {
  tabela: Table2, grade: LayoutGrid, board: LayoutDashboard, kanban: Columns3, matriz: Grid2x2, cards: List, lista: List,
  agrupada: ListTree, canvas: Workflow, calendario: CalendarDays, "linha-do-tempo": Timer, grafico: ChartNoAxesColumn,
};

interface Props {
  contexto: "notas" | "tarefas";
  visualizacoes: VisualizacaoPersonalizada[];
  ativa: string | null;
  modo: LayoutVisao;
  filtros: EstadoFiltros;
  selecionar: (id: string | null) => void;
  salvar: (visualizacao: VisualizacaoPersonalizada) => void;
  excluir: (id: string) => void;
  modoLocal?: LayoutVisao;
  mudarModoLocal: (modo?: LayoutVisao) => void;
  filtro?: ReactNode;
  /** Opções dos filtros da Visão (pastas, tags, equipes e donos existentes). */
  contextoFiltros?: ContextoFiltros;
  temTarefas?: boolean;
}

type ContextoFiltros = { equipes: { id: string; nome: string }[]; pastas: { caminho: string; nome: string }[]; tags: string[]; donos: { valor: string; nome: string }[] };
const SEM_CONTEXTO: ContextoFiltros = { equipes: [], pastas: [], tags: [], donos: [] };

export function VisualizacoesPersonalizadas({ contexto, visualizacoes, ativa, modo, filtros, selecionar, salvar, excluir, modoLocal, mudarModoLocal, filtro, contextoFiltros = SEM_CONTEXTO, temTarefas = contexto === "tarefas" }: Props) {
  const [editando, setEditando] = useState<VisualizacaoPersonalizada | null>(null);
  const [nova, setNova] = useState(false);
  /** Visão nova sem nome digitado: o nome acompanha o tipo escolhido até a pessoa escrever o seu. */
  const [nomeAutomatico, setNomeAutomatico] = useState(false);
  const nomeDoTipo = (valor: LayoutVisao) => TIPOS.find((t) => t.valor === valor)?.nome ?? "";
  const [idParaExcluir, setIdParaExcluir] = useState<string | null>(null);
  const [nomeEmEdicao, setNomeEmEdicao] = useState<{ id: string; nome: string } | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; fechando?: boolean } | null>(null);
  const prazoDoMenu = useRef<number>();
  const fecharMenu = useCallback(() => {
    setMenu((atual) => atual && { ...atual, fechando: true });
    window.clearTimeout(prazoDoMenu.current);
    prazoDoMenu.current = window.setTimeout(() => setMenu(null), 140);
  }, []);
  useEffect(() => () => window.clearTimeout(prazoDoMenu.current), []);
  function abrirMenu(id: string, aba: HTMLButtonElement) {
    if (menu?.id === id && !menu.fechando) { fecharMenu(); return; }
    window.clearTimeout(prazoDoMenu.current);
    const caixa = aba.getBoundingClientRect();
    setMenu({ id, x: caixa.left, y: caixa.bottom + 4 });
  }
  const [arraste, setArraste] = useState<{ origem: number; destino: number; largura: number; deslocamento: number } | null>(null);
  const gesto = useRef<{ ponteiro: number; inicio: number; rolagem: number; origem: number; largura: number; centros: number[]; destino: number } | null>(null);
  const ignorarClique = useRef(false);
  const desktop = useIsDesktop();
  const trilhoAbas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const trilho = trilhoAbas.current;
    const selecionada = trilho?.querySelector('[aria-pressed="true"]');
    if (!trilho || !selecionada) return;
    const area = trilho.getBoundingClientRect();
    const aba = selecionada.getBoundingClientRect();
    if (aba.left < area.left) trilho.scrollLeft -= area.left - aba.left;
    if (aba.right > area.right) trilho.scrollLeft += aba.right - area.right;
  }, [ativa]);
  const disponiveis = TIPOS.filter((t) => contexto === "tarefas" || !t.tarefas);
  const abaDoMenu = visualizacoes.find((v) => v.id === menu?.id);
  const ordenadas = ordenarVisualizacoes(visualizacoes);
  const indiceAba = ordenadas.findIndex(({ visao }) => visao.id === editando?.id);
  const ultimaPosicao = ordenadas.at(-1)?.posicao ?? -1;
  const novoId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const medidaNome = useRef<HTMLSpanElement>(null);
  const [larguraNome, setLarguraNome] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!nomeEmEdicao) { setLarguraNome(undefined); return; }
    // A célula inclui 12px de folga para o cursor; a caixa de fora fica 3px acima do texto.
    setLarguraNome(Math.max(16, Math.ceil(medidaNome.current?.offsetWidth ?? 0) - 9));
  }, [nomeEmEdicao?.id, nomeEmEdicao?.nome]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Renomear direto na aba: Enter ou clicar fora salva; Esc cancela; nome vazio mantém o anterior. */
  function confirmarNome() {
    if (!nomeEmEdicao) return;
    const visao = visualizacoes.find((v) => v.id === nomeEmEdicao.id);
    const nome = nomeEmEdicao.nome.trim();
    setNomeEmEdicao(null);
    if (visao && nome && nome !== visao.nome) salvar({ ...visao, nome });
  }
  function configurar(visao: VisualizacaoPersonalizada) {
    setNova(false);
    setNomeAutomatico(false);
    setEditando(visao);
  }
  function duplicar(visao: VisualizacaoPersonalizada) {
    // Duplica na hora, sem janela de confirmação: a cópia entra no fim das abas e já fica selecionada.
    const copia = { ...visao, id: novoId(), nome: `${visao.nome} (cópia)`.slice(0, 80), posicao: ultimaPosicao + 1 };
    salvar(copia);
    selecionar(copia.id);
    setEditando(null);
  }
  function criar() {
    setNova(true);
    const modoDesktop = modo === "lista" || modo === "agrupada" || (contexto === "tarefas" && modo === "cards") ? (contexto === "tarefas" ? "tabela" : "cards") : modo;
    setNomeAutomatico(true);
    setEditando({ id: novoId(), nome: nomeDoTipo(modoDesktop), contexto, modo: modoDesktop, modoMobile: modo === "agrupada" ? modo : "lista", filtros: ESTADO_VAZIO, posicao: ultimaPosicao + 1 });
  }
  const camposDisponiveis = camposDaVisao(contexto);
  const campos = editando?.campos ?? (editando?.modo === "lista" ? camposPadraoDaLista(contexto) : camposDisponiveis);
  const mudar = (parcial: Partial<VisualizacaoPersonalizada>) => setEditando((atual) => atual && ({ ...atual, ...parcial }));
  const regras = editando?.regras ?? [];
  function mudarRegra(indice: number, parcial: Partial<RegraVisao>) {
    mudar({ regras: regras.map((regra, posicao) => posicao === indice ? { ...regra, ...parcial } : regra) });
  }
  function moverCampo(campo: CampoVisao, direcao: number) {
    const ordem = [...campos];
    const indice = ordem.indexOf(campo);
    [ordem[indice], ordem[indice + direcao]] = [ordem[indice + direcao], ordem[indice]];
    mudar({ campos: ordem });
  }
  const classeCampo = "ecos-input mt-1 block w-full";
  const opcoesLayout: OpcaoMenu<LayoutVisao>[] = disponiveis.map((t) => ({ valor: t.valor, rotulo: t.nome, icone: !desktop && t.valor === "grade" ? Rows2 : ICONES[t.valor] }));
  const opcoesLocal: OpcaoMenu<string>[] = [{ valor: "", rotulo: "Usar o layout da visão" }, ...opcoesLayout];
  const opcoesAgrupar: OpcaoMenu<string>[] = [{ valor: "", rotulo: "Padrão do layout" }, { valor: "-", rotulo: "Sem agrupamento" }, ...AGRUPAMENTOS.filter((campo) => camposDisponiveis.includes(campo)).map((campo) => ({ valor: campo as string, rotulo: CAMPOS_VISAO[campo] }))];
  const opcoesDisposicao: OpcaoMenu<"colunas" | "mosaico">[] = [{ valor: "mosaico", rotulo: "Mosaico" }, { valor: "colunas", rotulo: "Colunas lado a lado" }];
  const opcoesData: OpcaoMenu<DataVisao>[] = (Object.entries(DATAS_VISAO) as [DataVisao, string][]).filter(([campo]) => contexto === "tarefas" || campo === "criada" || campo === "editada").map(([valor, rotulo]) => ({ valor, rotulo }));
  const opcoesEscopo: OpcaoMenu<EscopoPastas>[] = (Object.entries(ESCOPOS_PASTAS) as [EscopoPastas, string][]).map(([valor, rotulo]) => ({ valor, rotulo }));
  const opcoesCombinar: OpcaoMenu<"todas" | "qualquer">[] = [{ valor: "todas", rotulo: "Todas as regras" }, { valor: "qualquer", rotulo: "Qualquer regra" }];
  const opcoesCampoRegra: OpcaoMenu<string>[] = [{ valor: "titulo", rotulo: "Título" }, ...camposDisponiveis.map((campo) => ({ valor: campo as string, rotulo: CAMPOS_VISAO[campo] }))];
  const opcoesOperador: OpcaoMenu<RegraVisao["operador"]>[] = (Object.entries(OPERADORES_VISAO) as [RegraVisao["operador"], string][]).map(([valor, rotulo]) => ({ valor, rotulo }));
  const rotuloCampo = "mb-1.5 block text-xs font-medium text-text-secondary";
  const botaoIcone = "flex size-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-2 hover:text-text-primary disabled:pointer-events-none disabled:opacity-30";
  function moverAba(direcao: -1 | 1) {
    const destino = indiceAba + direcao;
    const vizinha = ordenadas[destino]?.posicao;
    if (vizinha === undefined) return;
    const seguinte = ordenadas[destino + direcao]?.posicao ?? vizinha + direcao * 2;
    mudar({ posicao: (vizinha + seguinte) / 2 });
  }
  function soltarAba(origem: number, indice: number) {
    if (origem === indice) return;
    const restantes = ordenadas.filter((_, posicao) => posicao !== origem);
    const anterior = restantes[indice - 1]?.posicao;
    const seguinte = restantes[indice]?.posicao;
    const posicao = anterior === undefined ? seguinte - 1 : seguinte === undefined ? anterior + 1 : (anterior + seguinte) / 2;
    salvar({ ...ordenadas[origem].visao, posicao });
  }
  function iniciarArraste(e: PointerEvent<HTMLButtonElement>, origem: number) {
    ignorarClique.current = false;
    const trilho = trilhoAbas.current;
    if (!desktop || !trilho || e.pointerType === "touch" || e.button !== 0 || ordenadas.length < 2) return;
    const caixas = Array.from(trilho.querySelectorAll("[data-aba-visao]"), (aba) => aba.getBoundingClientRect());
    gesto.current = { ponteiro: e.pointerId, inicio: e.clientX, rolagem: trilho.scrollLeft, origem, largura: caixas[origem].width, centros: caixas.map((caixa) => caixa.left + caixa.width / 2), destino: origem };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moverArraste(e: PointerEvent<HTMLButtonElement>) {
    const atual = gesto.current;
    const trilho = trilhoAbas.current;
    if (!atual || !trilho || atual.ponteiro !== e.pointerId) return;
    if (!ignorarClique.current && Math.abs(e.clientX - atual.inicio) < 5) return;
    ignorarClique.current = true;
    const area = trilho.getBoundingClientRect();
    if (e.clientX > area.right - 24) trilho.scrollLeft += 12;
    else if (e.clientX < area.left + 24) trilho.scrollLeft -= 12;
    const deslocamento = e.clientX - atual.inicio + trilho.scrollLeft - atual.rolagem;
    const centro = atual.centros[atual.origem] + deslocamento;
    atual.destino = atual.centros.filter((posicao, indice) => indice !== atual.origem && posicao < centro).length;
    setArraste({ origem: atual.origem, destino: atual.destino, largura: atual.largura, deslocamento });
  }
  function encerrarArraste(e: PointerEvent<HTMLButtonElement>, confirmar: boolean) {
    const atual = gesto.current;
    if (!atual || atual.ponteiro !== e.pointerId) return;
    gesto.current = null;
    setArraste(null);
    if (confirmar && ignorarClique.current) soltarAba(atual.origem, atual.destino);
  }
  const classeBotao = "min-h-9 rounded-lg px-3 text-sm text-text-secondary hover:bg-surface-2 hover:text-text-primary";
  return <>
    <div className="mb-3 flex min-w-0 items-center gap-1 border-b border-border/35" role="group" aria-label="Visualizações">
      <div ref={trilhoAbas} onScroll={() => { if (menu && !menu.fechando) fecharMenu(); }} className="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <GrupoDeslizante className="flex w-max shrink-0 select-none items-center" classeRealce={`after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-text-primary ${arraste ? "opacity-0" : ""}`}>
        {ordenadas.map(({ visao: v }, indice) => {
          const modoDaAba = v.id === ativa && modoLocal ? modoLocal : desktop ? v.modo : v.modoMobile;
          const Icone = !desktop && modoDaAba === "grade" ? Rows2 : ICONES[modoDaAba];
          const movendo = arraste?.origem === indice;
          let x = 0;
          if (arraste) {
            if (movendo) x = arraste.deslocamento;
            else if (arraste.origem < indice && indice <= arraste.destino) x = -arraste.largura;
            else if (arraste.destino <= indice && indice < arraste.origem) x = arraste.largura;
          }
          if (nomeEmEdicao?.id === v.id) return <div key={v.id} data-aba-visao aria-pressed={ativa === v.id ? "true" : undefined} className="relative z-10 flex h-10 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-sm font-semibold text-text-primary">
            <Icone size={15} aria-hidden />
            {/* O campo e um texto invisível dividem a mesma célula: o campo nunca é mais estreito que o texto (então nunca rola),
                e a caixa de fora anima a largura até o nome. */}
            <span className="relative -mx-[3px] box-content block h-5 overflow-hidden px-[3px] transition-[width] duration-500 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none" style={{ width: larguraNome }}>
              <span ref={medidaNome} className="inline-grid max-w-[492px] min-w-[2ch]">
                <span aria-hidden className="invisible col-start-1 row-start-1 min-w-0 overflow-hidden whitespace-pre">{nomeEmEdicao.nome}<span className="inline-block w-3" /></span>
                <input autoFocus aria-label="Nome da visão" maxLength={80} value={nomeEmEdicao.nome}
                  onFocus={(e) => { const fim = e.currentTarget.value.length; e.currentTarget.setSelectionRange(fim, fim); }}
                  onChange={(e) => setNomeEmEdicao({ ...nomeEmEdicao, nome: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); confirmarNome(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setNomeEmEdicao(null); } }}
                  onBlur={confirmarNome}
                  className="col-start-1 row-start-1 h-5 w-full min-w-0 bg-transparent p-0 text-sm font-semibold text-text-primary !shadow-none !outline-none !ring-0 focus:!border-transparent" />
              </span>
            </span>
          </div>;
          return <button type="button" key={v.id} data-aba-visao data-gatilho-menu-explorador={menu?.id === v.id ? "" : undefined}
            aria-pressed={ativa === v.id} aria-haspopup="menu" aria-expanded={menu?.id === v.id && !menu.fechando}
            onContextMenu={(e) => {
              e.preventDefault();
              abrirMenu(v.id, e.currentTarget);
            }}
            onClick={(e) => {
              if (e.detail !== 0 && ignorarClique.current) return;
              if (v.id === ativa) abrirMenu(v.id, e.currentTarget);
              else selecionar(v.id);
            }}
            onPointerDown={(e) => iniciarArraste(e, indice)} onPointerMove={moverArraste}
            onPointerUp={(e) => encerrarArraste(e, true)} onPointerCancel={(e) => encerrarArraste(e, false)}
            onLostPointerCapture={(e) => encerrarArraste(e, false)}
            style={x ? { transform: `translateX(${x}px)` } : undefined}
            className={`relative flex h-10 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-sm hover:text-text-primary ${ativa === v.id ? "font-semibold text-text-primary" : "text-text-muted"} ${movendo ? "z-20 cursor-grabbing text-text-primary" : "z-10"} ${arraste && !movendo ? "transition-transform duration-200 ease-out motion-reduce:transition-none" : ""}`}>
            <span className={`flex min-w-0 items-center gap-1.5 transition-[filter,opacity] duration-200 ease-out motion-reduce:transition-none ${arraste && !movendo ? "blur-[0.7px] opacity-70" : ""}`}>
            <Icone size={15} aria-hidden /><span className="max-w-[492px] truncate">{v.nome}</span>
            </span>
          </button>;
        })}
        </GrupoDeslizante>
      </div>
      <button type="button" onClick={criar} aria-label="Nova visão" title="Nova visão" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"><CirclePlus size={16} /></button>
      {filtro}
    </div>
    {menu && abaDoMenu && <MenuExplorador key={menu.id} x={menu.x} y={menu.y} rotulo={abaDoMenu.nome} aoFechar={fecharMenu} fechando={menu.fechando} itens={[
      { rotulo: "Renomear", icone: Pencil, acao: () => setNomeEmEdicao({ id: abaDoMenu.id, nome: abaDoMenu.nome }) },
      { rotulo: "Configurar visão", icone: Settings2, acao: () => configurar(abaDoMenu) },
      { rotulo: "Duplicar visão", icone: Copy, acao: () => duplicar(abaDoMenu) },
      { rotulo: "Excluir visão", icone: Trash2, perigo: true, acao: () => setIdParaExcluir(abaDoMenu.id) },
    ]} />}
    {idParaExcluir && <Dialog rotuloId="excluir-visualizacao-titulo" onFechar={() => setIdParaExcluir(null)}>
      <div className="w-full max-w-xs rounded-xl border border-border bg-surface-1 p-5 text-center shadow-nav">
        <h2 id="excluir-visualizacao-titulo" className="mb-2 text-sm font-semibold text-text-primary">Excluir esta visão?</h2>
        <div className="grid gap-2">
          <button type="button" onClick={() => { excluir(idParaExcluir); setIdParaExcluir(null); }} className="min-h-9 rounded-md border border-error/25 px-3 text-sm font-medium text-error hover:bg-error/10">Excluir visão</button>
          <button type="button" autoFocus onClick={() => setIdParaExcluir(null)} className="min-h-9 rounded-md border border-border px-3 text-sm font-medium text-text-primary hover:bg-surface-2">Cancelar</button>
        </div>
      </div>
    </Dialog>}
    {editando && <Dialog rotuloId="visualizacao-titulo" onFechar={() => setEditando(null)}>
      <form className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-1 shadow-nav" onSubmit={(e) => { e.preventDefault(); const nome = editando.nome.trim() || (nova ? nomeDoTipo(editando.modo) : ""); if (!nome) return; salvar({ ...editando, nome }); if (nova) selecionar(editando.id); setEditando(null); }}>
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-text-secondary">{(() => { const Icone = !desktop && editando.modo === "grade" ? Rows2 : ICONES[editando.modo]; return <Icone size={17} />; })()}</span>
          <div className="min-w-0 flex-1">
            <h2 id="visualizacao-titulo" className="text-base font-semibold text-text-primary">{nova ? "Nova visão" : "Configurar visão"}</h2>
            <p className="truncate text-xs text-text-muted">Como esta lista aparece e quais itens ela mostra.</p>
          </div>
          <button type="button" aria-label="Fechar" onClick={() => setEditando(null)} className="flex size-9 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-2 hover:text-text-primary"><X size={17} /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <SecaoVisao titulo="Geral">
            <label className="block"><span className={rotuloCampo}>Nome</span><input required={!nova} maxLength={80} value={editando.nome} onChange={(e) => { setNomeAutomatico(nova && !e.target.value.trim()); setEditando({ ...editando, nome: e.target.value }); }} placeholder={nomeDoTipo(editando.modo) || "Ex.: Urgentes da semana"} className="ecos-input w-full" /></label>
            {!nova && ordenadas.length > 1 && <div className="flex items-center justify-between gap-3">
              <span className={rotuloCampo + " mb-0"}>Posição da aba</span>
              <div className="flex items-center gap-1">
                <button type="button" disabled={indiceAba <= 0} onClick={() => moverAba(-1)} aria-label="Mover para antes" title="Mover para antes" className={botaoIcone}><ChevronLeft size={16} /></button>
                <button type="button" disabled={indiceAba >= ordenadas.length - 1} onClick={() => moverAba(1)} aria-label="Mover para depois" title="Mover para depois" className={botaoIcone}><ChevronRight size={16} /></button>
              </div>
            </div>}
          </SecaoVisao>

          <SecaoVisao titulo="Apresentação" descricao="O layout pode ser diferente no computador e no celular.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Campo rotulo="No computador"><SeletorEcos valor={editando.modo} ariaLabel="No computador" opcoes={opcoesLayout} onChange={(v) => mudar(nomeAutomatico ? { modo: v, nome: nomeDoTipo(v) } : { modo: v })} classe="ecos-input w-full" /></Campo>
              <Campo rotulo="No celular"><SeletorEcos valor={editando.modoMobile} ariaLabel="No celular" opcoes={opcoesLayout} onChange={(v) => mudar({ modoMobile: v })} classe="ecos-input w-full" /></Campo>
              <Campo rotulo="Agrupar por"><SeletorEcos valor={editando.agrupar === null ? "-" : editando.agrupar ?? ""} ariaLabel="Agrupar por" opcoes={opcoesAgrupar} onChange={(v) => mudar({ agrupar: v === "-" ? null : (v || undefined) as AgrupamentoVisao | undefined })} classe="ecos-input w-full" /></Campo>
              {editando.modo === "board" && <Campo rotulo="Disposição dos grupos"><SeletorEcos valor={editando.disposicao === "mosaico" || editando.disposicao === "secoes" ? "mosaico" : "colunas"} ariaLabel="Disposição dos grupos" opcoes={opcoesDisposicao} onChange={(v) => mudar({ disposicao: v })} classe="ecos-input w-full" /></Campo>}
              <Campo rotulo="Data do calendário e da linha do tempo"><SeletorEcos valor={editando.data ?? (contexto === "tarefas" ? "prazo" : "criada")} ariaLabel="Data do calendário e da linha do tempo" opcoes={opcoesData} onChange={(v) => mudar({ data: v })} classe="ecos-input w-full" /></Campo>
              {!nova && editando.id === ativa && <Campo rotulo="Layout neste aparelho"><SeletorEcos valor={modoLocal ?? ""} ariaLabel="Layout neste aparelho" opcoes={opcoesLocal} onChange={(v) => mudarModoLocal((v || undefined) as LayoutVisao | undefined)} classe="ecos-input w-full" /></Campo>}
            </div>
          </SecaoVisao>

          <SecaoVisao titulo="Filtros" descricao="Valem sempre que esta visão for aberta. Na lista você pode ajustá-los por um momento e voltar com “Limpar seleção”.">
            <Campo rotulo="Pastas"><SeletorEcos valor={editando.escopoPastas ?? "atual"} ariaLabel="Pastas da visão" opcoes={opcoesEscopo} onChange={(v) => mudar({ escopoPastas: v })} classe="ecos-input w-full" /></Campo>
            <BarraFiltros soChips semPastas estado={editando.filtros} onChange={(filtros) => mudar({ filtros })} contexto={contextoFiltros} visiveis={0} total={0} temTarefas={temTarefas} />
            <div className="border-t border-border pt-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className={rotuloCampo + " mb-0"}>Regras avançadas</span>
                {regras.length > 1 && <div className="flex items-center gap-2"><span className="text-xs text-text-muted">Combinar</span><SeletorEcos valor={editando.combinar ?? "todas"} ariaLabel="Combinar regras" opcoes={opcoesCombinar} onChange={(v) => mudar({ combinar: v })} classe="ecos-input min-h-8 !py-1 text-xs" alinhar="dir" /></div>}
              </div>
              {regras.length === 0 && <p className="mb-2 text-xs text-text-muted">Nenhuma regra. Use regras para filtrar por texto do título, pasta, tags e outros campos.</p>}
              <div className="space-y-2">
                {regras.map((regra, indice) => <div key={indice} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-border bg-surface-1 p-2">
                  <SeletorEcos valor={regra.campo} ariaLabel={`Campo da regra ${indice + 1}`} opcoes={opcoesCampoRegra} onChange={(v) => mudarRegra(indice, { campo: v as RegraVisao["campo"] })} classe="ecos-input w-full" />
                  <SeletorEcos valor={regra.operador} ariaLabel={`Operador da regra ${indice + 1}`} opcoes={opcoesOperador} onChange={(v) => mudarRegra(indice, { operador: v })} classe="ecos-input w-full" />
                  <button type="button" aria-label={`Remover regra ${indice + 1}`} onClick={() => mudar({ regras: regras.filter((_, posicao) => posicao !== indice) })} className={botaoIcone}><X size={15} /></button>
                  {regra.operador !== "vazio" && regra.operador !== "preenchido" && <input required aria-label={`Valor da regra ${indice + 1}`} placeholder="Valor" value={regra.valor} onChange={(e) => mudarRegra(indice, { valor: e.target.value })} className="ecos-input col-span-3 w-full" />}
                </div>)}
              </div>
              <button type="button" onClick={() => mudar({ regras: [...regras, { campo: "titulo", operador: "contem", valor: "" }] })} className="mt-2 flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-text-secondary hover:bg-surface-2 hover:text-text-primary"><CirclePlus size={14} />Adicionar regra</button>
            </div>
          </SecaoVisao>

          <SecaoVisao titulo="Campos exibidos" descricao="Aparecem na tabela, na lista e nos cartões. A ordem aqui é a ordem na tela.">
            <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface-1">
              {[...campos, ...camposDisponiveis.filter((campo) => !campos.includes(campo))].map((campo, indice) => {
                const marcado = campos.includes(campo);
                return <div key={campo} className="flex items-center gap-2 px-3 py-1.5">
                  <CaixaEcos marcado={marcado} onChange={(m) => mudar({ campos: m ? [...campos, campo] : campos.filter((atual) => atual !== campo) })} rotulo={CAMPOS_VISAO[campo]} />
                  {marcado && <div className="flex items-center gap-0.5">
                    <button type="button" disabled={indice === 0} aria-label={`Subir ${CAMPOS_VISAO[campo]}`} onClick={() => moverCampo(campo, -1)} className={botaoIcone}><ChevronUp size={15} /></button>
                    <button type="button" disabled={indice === campos.length - 1} aria-label={`Descer ${CAMPOS_VISAO[campo]}`} onClick={() => moverCampo(campo, 1)} className={botaoIcone}><ChevronDown size={15} /></button>
                  </div>}
                </div>;
              })}
            </div>
          </SecaoVisao>
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
          {!nova && <>
            <button type="button" className="flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm text-text-secondary hover:bg-surface-2 hover:text-text-primary" onClick={() => duplicar(editando)}><Copy size={15} />Duplicar</button>
            <button type="button" className="flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm text-error hover:bg-error/10" onClick={() => { setIdParaExcluir(editando.id); setEditando(null); }}><Trash2 size={15} />Excluir</button>
          </>}
          <button type="button" onClick={() => setEditando(null)} className="ml-auto h-10 rounded-lg px-4 text-sm text-text-secondary hover:bg-surface-2 hover:text-text-primary">Cancelar</button>
          <button type="submit" className="h-10 rounded-lg bg-steel-500 px-5 text-sm font-medium text-white hover:bg-steel-400">Salvar</button>
        </footer>
      </form>
    </Dialog>}
  </>;
}

function SecaoVisao({ titulo, descricao, children }: { titulo: string; descricao?: string; children: ReactNode }) {
  return <section className="rounded-xl border border-border bg-surface-2/40 p-4">
    <h3 className="text-sm font-semibold text-text-primary">{titulo}</h3>
    {descricao && <p className="mt-0.5 text-xs text-text-muted">{descricao}</p>}
    <div className="mt-3 space-y-3">{children}</div>
  </section>;
}

function Campo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return <div><span className="mb-1.5 block text-xs font-medium text-text-secondary">{rotulo}</span>{children}</div>;
}

/** Caixa de seleção do Ecos (sem o checkbox nativo): o rótulo inteiro é clicável. */
function CaixaEcos({ marcado, onChange, rotulo }: { marcado: boolean; onChange: (marcado: boolean) => void; rotulo: string }) {
  return <button type="button" role="checkbox" aria-checked={marcado} onClick={() => onChange(!marcado)} className="group flex min-h-8 flex-1 items-center gap-2.5 rounded-md text-left text-sm text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-steel-400">
    <span aria-hidden className={`flex size-[18px] shrink-0 items-center justify-center rounded-md border transition-colors duration-150 ${marcado ? "border-steel-500 bg-steel-500 text-white" : "border-border bg-surface-1 group-hover:border-steel-400/70"}`}>
      <Check size={12} strokeWidth={3} className={`transition-opacity duration-150 ${marcado ? "opacity-100" : "opacity-0"}`} />
    </span>
    {rotulo}
  </button>;
}
