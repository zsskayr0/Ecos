import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpRight, BoxSelect, CalendarClock, Crosshair, Folder, GripVertical, Hash, ExternalLink, Focus, LogOut, RotateCcw, FolderTree, Hand, LayoutGrid, Link2Off, Maximize, Minus, Plus, Settings2, Spline, Workflow, Waypoints, type LucideIcon } from "lucide-react";

import { MenuExplorador, type ItemMenuExplorador } from "@/desktop/MenuExplorador";
import type { PreferenciasCanvas } from "@/lib/preferencias-canvas";
import { CartaoCanvas } from "./CartaoCanvas";
import { tamanhoDo } from "./geometria";
import { calcularLayout, chaveSalvaGrupo, grupoDono, GRUPOS_FOCO, layoutFoco, posicaoParaSalvar, type LadoFoco } from "./layout";
import { MotorCanvas, type Camera } from "./motor-canvas";
import type { ArestaCanvas, EstiloLinha, Grupo, ModoAgrupamento, NoCanvas, Ponto } from "./tipos";
import "./canvas.css";

export interface AcaoMenuCanvas extends ItemMenuExplorador {}

interface Props {
  nos: NoCanvas[];
  arestas: ArestaCanvas[];
  prefs: PreferenciasCanvas;
  alterarPrefs: (m: Partial<PreferenciasCanvas>) => void;
  /** Posições salvas do modo atual (formato de `layout.ts`: relativas à moldura dona). */
  posicoes?: Map<string, Ponto>;
  /** Grava posições do modo (só as que mudaram). Sem isso, ficam só na sessão. */
  aoSalvarPosicoes?: (modo: ModoAgrupamento, mudancas: Map<string, Ponto>) => void;
  /** Esquece o arranjo manual do modo (volta ao automático). */
  aoReorganizar?: (modo: ModoAgrupamento) => void;
  /** Identifica o contexto (tela/pasta/espaço) para lembrar a câmera. */
  chaveCamera: string;
  aoAbrir: (no: NoCanvas, direto: boolean) => void;
  /** Liga dois itens (soltar a linha de uma porta em outro cartão). Sem isso, as portas não aparecem. */
  aoConectar?: (origem: NoCanvas, destino: NoCanvas) => void;
  /** Desfaz uma ligação (menu da linha clicada). */
  aoDesconectar?: (aresta: ArestaCanvas, origem: NoCanvas, destino: NoCanvas) => void;
  /** Ações extras do menu de contexto de um cartão. */
  acoesMenu?: (no: NoCanvas) => AcaoMenuCanvas[];
  /** Conteúdo por cima, no canto superior (filtros, título). */
  cabecalho?: ReactNode;
  rotulo?: string;
  vazio?: ReactNode;
  /** Versão miniatura (painel lateral): sem barra de ferramentas. */
  compacto?: boolean;
  /**
   * Modo foco (arranjo da tela de Conexões): este item no centro, quem o menciona à esquerda, o que ele menciona à
   * direita, tags em cima. Posições mexidas nele não são gravadas.
   */
  centro?: string | null;
  /** Mostra "Focar" no menu do cartão. */
  aoFocar?: (no: NoCanvas) => void;
  /** Botão "Sair do foco" na barra. */
  aoSairFoco?: () => void;
  /** Botões direto no cartão (ex.: ver onde está, abrir). `lado` vem do modo foco. */
  acoesCartao?: (no: NoCanvas, lado: LadoFoco | "centro" | null) => AcaoMenuCanvas[];
}

const ESTILOS: { valor: EstiloLinha; rotulo: string; icone: LucideIcon }[] = [
  { valor: "curva", rotulo: "Linhas curvas", icone: Spline },
  { valor: "circuito", rotulo: "Linhas em circuito", icone: Workflow },
  { valor: "reta", rotulo: "Linhas retas", icone: Waypoints },
];
const MODOS: { valor: ModoAgrupamento; rotulo: string; icone: LucideIcon; dica: string }[] = [
  { valor: "livre", rotulo: "Sem agrupar", icone: Waypoints, dica: "Cartões livres pela mesa" },
  { valor: "grupo", rotulo: "Agrupar", icone: LayoutGrid, dica: "Molduras pela primeira camada de pastas" },
  { valor: "subgrupo", rotulo: "Subagrupar", icone: FolderTree, dica: "Molduras por todas as camadas de pastas" },
];

function lerCamera(chave: string): Camera | null {
  try {
    const c = JSON.parse(localStorage.getItem(chave) ?? "null");
    return c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z) ? c : null;
  } catch { return null; }
}

/**
 * Canvas do Ecos: mesa infinita com cartões ligados por linhas. Componente reutilizável — a tela /canvas, as listas
 * de notas/tarefas e o explorador passam seus próprios nós e arestas.
 */
export function CanvasEcos({ nos, arestas, prefs, alterarPrefs, posicoes, aoSalvarPosicoes, aoReorganizar, chaveCamera, aoAbrir, aoConectar, aoDesconectar, acoesMenu, cabecalho, rotulo = "Canvas de conexões", vazio, compacto = false, centro = null, aoFocar, aoSairFoco, acoesCartao }: Props) {
  const navigate = useNavigate();
  const raiz = useRef<HTMLDivElement>(null);
  const fundo = useRef<HTMLCanvasElement>(null);
  const linhas = useRef<HTMLCanvasElement>(null);
  const mundo = useRef<HTMLDivElement>(null);
  const motor = useRef<MotorCanvas | null>(null);
  const [visiveis, setVisiveis] = useState<string[]>([]);
  const [selecao, setSelecao] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [ferramenta, setFerramenta] = useState<"mover" | "selecionar">("mover");
  const [menu, setMenu] = useState<{ id: string | null; x: number; y: number; aresta?: ArestaCanvas } | null>(null);
  const [gruposSaindo, setGruposSaindo] = useState<Grupo[]>([]);
  /** Posições mexidas nesta sessão, por modo (sobrepõem `posicoes` até a gravação voltar pela prop). */
  const [locais, setLocais] = useState<Record<ModoAgrupamento, Map<string, Ponto>>>({ livre: new Map(), grupo: new Map(), subgrupo: new Map() });
  const modo = prefs.agrupamento;
  const chaveCam = `ecos:canvas:camera:${chaveCamera}:${centro ? `foco:${centro}` : modo}`;

  // Filtros de tipo da preferência + "sem conexão".
  const { nosVis, arestasVis } = useMemo(() => {
    let ns = nos.filter((n) => prefs.tipos[n.tipo]);
    const ids = new Set(ns.map((n) => n.id));
    const as = arestas.filter((a) => prefs.arestas[a.tipo] && ids.has(a.origem) && ids.has(a.destino) && a.origem !== a.destino);
    if (!prefs.semConexao) {
      const ligados = new Set(as.flatMap((a) => [a.origem, a.destino]));
      ns = ns.filter((n) => ligados.has(n.id));
    }
    return { nosVis: ns, arestasVis: as };
  }, [nos, arestas, prefs.tipos, prefs.arestas, prefs.semConexao]);

  const porId = useMemo(() => new Map(nosVis.map((n) => [n.id, n])), [nosVis]);
  const vizinhos = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const a of arestasVis) {
      (m.get(a.origem) ?? m.set(a.origem, new Set()).get(a.origem)!).add(a.destino);
      (m.get(a.destino) ?? m.set(a.destino, new Set()).get(a.destino)!).add(a.origem);
    }
    return m;
  }, [arestasVis]);
  const grauMax = useMemo(() => Math.max(0, ...[...vizinhos.values()].map((s) => s.size)), [vizinhos]);

  const salvas = useMemo(() => {
    const m = new Map(posicoes ?? []);
    for (const [k, v] of locais[modo]) m.set(k, v);
    return m;
  }, [posicoes, locais, modo]);

  /**
   * Modo livre sem nada salvo: a física roda uma vez e o resultado vira memória da sessão. Recarregar os dados (outro
   * item salvo em outra aba) não rearranja a mesa; só os itens novos procuram lugar perto dos vizinhos.
   */
  const memoriaLivre = useRef(new Map<string, Ponto>());
  const centroValido = centro && nosVis.some((n) => n.id === centro) ? centro : null;
  const layout = useMemo(() => {
    if (centroValido) return layoutFoco(nosVis, arestasVis, centroValido, prefs.densidade);
    const efetivas = modo === "livre" ? new Map([...memoriaLivre.current, ...salvas]) : salvas;
    const l = calcularLayout(nosVis, arestasVis, modo, prefs.densidade, efetivas);
    if (modo === "livre") memoriaLivre.current = new Map(l.pos);
    return l;
  }, [nosVis, arestasVis, modo, prefs.densidade, salvas, centroValido]);
  const ladoNoFoco = (layout as { lado?: Map<string, LadoFoco> }).lado;
  const grupoDoCartao = useMemo(() => {
    const m = new Map<string, string>();
    if (centroValido) return m;
    for (const n of nosVis) { const g = grupoDono(n, modo); if (g) m.set(n.id, g); }
    return m;
  }, [nosVis, modo, centroValido]);
  const ultimoLayout = useRef(layout);
  ultimoLayout.current = layout;

  const recentes = useRef({ porId, aoAbrir, aoConectar, aoDesconectar, modo, grupoDoCartao, aoSalvarPosicoes, centro: centroValido as string | null });
  recentes.current = { porId, aoAbrir, aoConectar, aoDesconectar, modo, grupoDoCartao, aoSalvarPosicoes, centro: centroValido };

  /** Converte o fim de um arrasto (posições absolutas) para o formato salvo e grava. */
  const aoMoverFim = useCallback((cartoes: Map<string, Ponto>, molduras: Map<string, Ponto>) => {
    const { modo: m, grupoDoCartao: dono, porId: ids } = recentes.current;
    // No foco o arranjo é calculado; mexer ali é só desta vez, não grava.
    if (recentes.current.centro) return;
    const grupos = new Map(ultimoLayout.current.grupos.map((g) => [g.chave, g]));
    const mudancas = new Map<string, Ponto>();
    if (m === "livre") {
      // Livre: congela a mesa inteira na 1ª mexida, senão a física rearranjaria os outros cartões.
      for (const [id, p] of ultimoLayout.current.pos) if (ids.has(id)) mudancas.set(id, posicaoParaSalvar(motor.current?.posicao(id) ?? p, undefined));
      for (const [id, p] of cartoes) mudancas.set(id, posicaoParaSalvar(p, undefined));
    } else if (molduras.size) {
      // Moldura arrastada: só ela grava (o conteúdo é relativo e vai junto). Submolduras levadas junto não mudam.
      for (const [chave, p] of molduras) {
        const g = grupos.get(chave);
        if (!g || (g.pai && molduras.has(g.pai))) continue;
        // O arrasto move o canto desenhado; o salvo é o canto lógico (pode diferir se a moldura cresceu para cima/esquerda).
        const o = g.origem ?? g.ret;
        const logico = { x: p.x + (o.x - g.ret.x), y: p.y + (o.y - g.ret.y) };
        mudancas.set(chaveSalvaGrupo(chave), posicaoParaSalvar(logico, g.pai ? grupos.get(g.pai) : undefined));
      }
    } else {
      for (const [id, p] of cartoes) {
        const g = dono.get(id);
        mudancas.set(id, posicaoParaSalvar(p, g ? grupos.get(g) : undefined));
      }
    }
    if (!mudancas.size) return;
    setLocais((atual) => ({ ...atual, [m]: new Map([...atual[m], ...mudancas]) }));
    recentes.current.aoSalvarPosicoes?.(m, mudancas);
  }, []);

  // Cria o motor uma vez.
  useLayoutEffect(() => {
    if (!raiz.current || !fundo.current || !linhas.current || !mundo.current) return;
    const m = new MotorCanvas(raiz.current, fundo.current, linhas.current, mundo.current, {
      aoVisiveis: (ids) => setVisiveis(ids),
      aoSelecao: (ids) => setSelecao(new Set(ids)),
      aoAbrir: (id, direto) => { const no = recentes.current.porId.get(id); if (no) recentes.current.aoAbrir(no, direto); },
      aoMenu: (id, x, y) => setMenu({ id, x, y }),
      aoMoverFim,
      aoConectar: (a, b) => {
        const { porId: ids, aoConectar: conectar } = recentes.current;
        const na = ids.get(a), nb = ids.get(b);
        if (na && nb && conectar) conectar(na, nb);
      },
      aoClicarAresta: (aresta, x, y) => { if (recentes.current.aoDesconectar) setMenu({ id: null, x, y, aresta }); },
      aoCamera: (cam) => {
        setZoom(cam.z);
        try { localStorage.setItem(raiz.current?.dataset.chaveCamera ?? "", JSON.stringify(cam)); } catch { /* sem armazenamento */ }
      },
    }, { ...prefs, densidade: prefs.densidade });
    motor.current = m;
    return () => { m.destruir(); motor.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => { motor.current?.definirConfig({ ...prefs }); }, [prefs]);
  useEffect(() => { if (motor.current) motor.current.ferramenta = ferramenta; }, [ferramenta]);
  // Antes do layout (mesma fase): o layout precisa dos tamanhos que os dados definem.
  useLayoutEffect(() => { motor.current?.definirDados(nosVis, arestasVis); }, [nosVis, arestasVis]);

  // Layout: anima entre arranjos; molduras que deixam de existir esmaecem antes de sair do DOM.
  const gruposAntes = useRef<Grupo[]>([]);
  /** Motores que já posicionaram a câmera (o StrictMode cria e descarta um motor antes do definitivo). */
  const comCamera = useRef(new WeakSet<MotorCanvas>());
  useLayoutEffect(() => {
    const m = motor.current;
    if (!m) return;
    const novas = new Set(layout.grupos.map((g) => g.chave));
    const sumiram = gruposAntes.current.filter((g) => !novas.has(g.chave));
    gruposAntes.current = layout.grupos;
    if (sumiram.length) {
      setGruposSaindo(sumiram);
      const t = window.setTimeout(() => setGruposSaindo([]), 280);
      m.definirLayout(layout, grupoDoCartao, true);
      return () => window.clearTimeout(t);
    }
    const primeira = !comCamera.current.has(m);
    m.definirLayout(layout, grupoDoCartao, !primeira);
    if (primeira && nosVis.length) {
      comCamera.current.add(m);
      const cam = lerCamera(chaveCam);
      if (cam) { m.definirCamera(cam); setZoom(cam.z); } else { m.enquadrar(false); setZoom(m.cam.z); }
    }
  }, [layout, grupoDoCartao, chaveCam, nosVis.length]);

  // Trocar de modo/contexto: volta à câmera daquele modo (ou enquadra).
  const chaveCamAnterior = useRef(chaveCam);
  useEffect(() => {
    if (chaveCamAnterior.current === chaveCam) return;
    chaveCamAnterior.current = chaveCam;
    const m = motor.current;
    if (!m) return;
    const cam = lerCamera(chaveCam);
    // Espera o layout novo assentar para enquadrar o destino, não a origem da animação.
    const t = window.setTimeout(() => { if (cam) m.irPara(cam); else m.enquadrar(true); }, 30);
    return () => window.clearTimeout(t);
  }, [chaveCam]);

  useEffect(() => { motor.current?.definirSelecao(selecao); }, [selecao]);
  const unico = selecao.size === 1 ? [...selecao][0] : null;
  // Clicar num cartão o traz para o meio da tela.
  useEffect(() => { if (unico) motor.current?.centralizar(unico); }, [unico]);
  /** Grupo do foco cujo nome aparece: o do cartão selecionado (o centro mostra todos). */
  const grupoAtivo = !centroValido || !unico ? null : unico === centroValido ? "*" : ({ entrada: GRUPOS_FOCO.entrada, saida: GRUPOS_FOCO.saida, tags: GRUPOS_FOCO.tags, externos: GRUPOS_FOCO.externos, outros: GRUPOS_FOCO.outros } as const)[ladoNoFoco?.get(unico) ?? "outros"];
  // Barra flutuante com as ações do cartão clicado, presa acima dele (no mundo, com escala inversa ao zoom).
  const barraNo = unico ? porId.get(unico) : undefined;
  const barraAcoes: AcaoMenuCanvas[] = !barraNo ? [] : [
    // Sem ações próprias do host: só "Abrir" (tag não abre).
    ...(acoesCartao ? acoesCartao(barraNo, unico === centroValido ? "centro" : ladoNoFoco?.get(unico!) ?? null)
      : barraNo.tipo === "tag" ? [] : [{ rotulo: "Abrir", icone: ArrowUpRight, acao: () => aoAbrir(barraNo, false) }]),
    ...(aoFocar && barraNo.id !== centroValido && barraNo.tipo !== "tag" && barraNo.tipo !== "link" ? [{ rotulo: "Focar", icone: Focus, acao: () => aoFocar(barraNo) }] : []),
  ];
  const barraPos = barraNo ? layout.pos.get(barraNo.id) : undefined;

  const registrar = useCallback((id: string, el: HTMLDivElement | null) => motor.current?.registrarCartao(id, el), []);
  const registrarMoldura = useCallback((chave: string, el: HTMLDivElement | null) => motor.current?.registrarMoldura(chave, el), []);

  const foco = useMemo(() => {
    if (!selecao.size) return null;
    const s = new Set(selecao);
    for (const id of selecao) for (const v of vizinhos.get(id) ?? []) s.add(v);
    return s;
  }, [selecao, vizinhos]);

  const contagemGrupo = useMemo(() => {
    const c = new Map<string, number>();
    for (const [, g] of grupoDoCartao) c.set(g, (c.get(g) ?? 0) + 1);
    return c;
  }, [grupoDoCartao]);

  const itensMenu = useMemo((): ItemMenuExplorador[] => {
    if (!menu) return [];
    if (menu.aresta) {
      const a = menu.aresta, na = porId.get(a.origem), nb = porId.get(a.destino);
      if (!na || !nb) return [];
      return [
        ...(na.tipo !== "tag" ? [{ rotulo: `Abrir ${na.titulo}`, icone: ExternalLink, acao: () => aoAbrir(na, false) }] : []),
        ...(nb.tipo !== "tag" ? [{ rotulo: `Abrir ${nb.titulo}`, icone: ExternalLink, acao: () => aoAbrir(nb, false) }] : []),
        ...(aoDesconectar && a.tipo !== "evento_nota" && a.tipo !== "evento_tarefa" ? [{ rotulo: a.tipo === "tag" ? "Tirar a tag do item" : "Desconectar", icone: Link2Off, perigo: true, acao: () => aoDesconectar(a, na, nb) }] : []),
      ];
    }
    const no = menu.id ? porId.get(menu.id) : null;
    if (!no) {
      return [
        { rotulo: "Enquadrar tudo", icone: Maximize, acao: () => motor.current?.enquadrar() },
        { rotulo: "Reorganizar automaticamente", icone: RotateCcw, acao: () => {
          setLocais((atual) => ({ ...atual, [modo]: new Map() }));
          if (modo === "livre") memoriaLivre.current = new Map();
          aoReorganizar?.(modo);
          window.setTimeout(() => motor.current?.enquadrar(), 40);
        } },
        ...(selecao.size ? [{ rotulo: "Limpar seleção", icone: Link2Off, acao: () => setSelecao(new Set()) }] : []),
      ];
    }
    return [
      ...(no.tipo !== "tag" ? [{ rotulo: "Abrir", icone: ExternalLink, acao: () => aoAbrir(no, false) }] : []),
      ...(aoFocar && no.id !== centroValido && no.tipo !== "tag" ? [{ rotulo: "Focar (ver as conexões dele)", icone: Focus, acao: () => aoFocar(no) }] : []),
      { rotulo: "Centralizar e ver ligações", icone: Crosshair, acao: () => motor.current?.enquadrar(true, [no.id, ...(vizinhos.get(no.id) ?? [])]) },
      ...(acoesMenu?.(no) ?? []),
    ];
  }, [menu, porId, selecao.size, aoAbrir, acoesMenu, vizinhos, modo, aoReorganizar, aoDesconectar, aoFocar, centroValido]);

  const grupos = layout.grupos;

  return (
    <div
      ref={raiz}
      className="ecos-canvas h-full w-full"
      data-chave-camera={chaveCam}
      data-vidro={prefs.vidro || undefined}
      data-foco={centroValido ? "" : undefined}
      style={{ ["--canvas-brilho" as string]: String(prefs.brilho) }}
      tabIndex={0}
      role="application"
      aria-label={`${rotulo}. Arraste para mover, role para aproximar, F enquadra, Enter abre o selecionado.`}
    >
      <canvas ref={fundo} className="ecos-canvas__camada" aria-hidden />
      <div ref={mundo} className="ecos-canvas__mundo">
        {[...gruposSaindo, ...grupos].map((g) => {
          const saindo = gruposSaindo.includes(g);
          return (
            <div key={(saindo ? "x:" : "") + g.chave} data-ativo={grupoAtivo === "*" || grupoAtivo === g.chave || undefined} ref={saindo ? undefined : (el) => registrarMoldura(g.chave, el)} className="ecos-canvas-moldura" data-solta={g.caminho === "" || undefined} data-nivel={Math.min(g.nivel, 3)} data-saindo={saindo || undefined}
              style={saindo ? { transform: `translate3d(${g.ret.x}px,${g.ret.y}px,0)`, width: g.ret.w, height: g.ret.h } : undefined}>
              <div className="ecos-canvas-moldura__cabecalho" data-canvas-moldura={g.chave} title={g.caminho.startsWith("#") ? g.titulo : g.caminho || g.titulo}>
                <span className="ecos-canvas-alca" data-canvas-alca title="Arrastar para mover a pasta" aria-hidden><GripVertical size={14} strokeWidth={2} /></span>
                {(() => { const I = g.caminho === "#tags" ? Hash : g.caminho === "#eventos" ? CalendarClock : Folder; return <I size={15} strokeWidth={1.8} className="ecos-canvas-moldura__icone" style={{ color: g.caminho === "#tags" ? "var(--ecos-canvas-tag)" : g.caminho === "#eventos" ? "var(--ecos-canvas-evento)" : undefined }} aria-hidden />; })()}
                <span className="truncate">{g.titulo}</span>
                <span className="ecos-canvas-moldura__conta">{contagemGrupo.get(g.chave) ?? ""}</span>
              </div>
            </div>
          );
        })}
        {visiveis.map((id) => {
          const no = porId.get(id);
          if (!no) return null;
          const grau = vizinhos.get(id)?.size ?? 0;
          return (
            <CartaoCanvas
              key={id}
              no={no}
              tamanho={tamanhoDo(no, prefs.densidade)}
              densidade={prefs.densidade}
              grau={grau}
              brilho={grau && grauMax ? Math.min(1, Math.log2(1 + grau) / Math.log2(1 + grauMax)) : 0}
              selecionado={selecao.has(id)}
              apagado={!!foco && !foco.has(id)}
              portas={!!aoConectar}
              registrar={registrar}
              centro={id === centroValido}
            />
          );
        })}
        {barraNo && barraPos && barraAcoes.length > 0 && (
          <div key={barraNo.id} className="ecos-canvas-flutuante" data-canvas-ui role="toolbar" aria-label={`Ações de ${barraNo.titulo}`}
            style={{ transform: `translate3d(${barraPos.x + tamanhoDo(barraNo, prefs.densidade).w / 2}px,${barraPos.y - 10}px,0) scale(calc(1 / var(--canvas-z, 1)))` }}>
            {barraAcoes.map(({ rotulo, icone: I, acao }) => (
              <button key={rotulo} type="button" className="ecos-canvas-flutuante__botao" onClick={acao} title={rotulo}><I size={14} strokeWidth={1.9} />{rotulo}</button>
            ))}
          </div>
        )}
      </div>
      <canvas ref={linhas} className="ecos-canvas__camada" aria-hidden />

      {!nosVis.length && vazio && <div className="absolute inset-0 grid place-items-center p-6" data-canvas-ui>{vazio}</div>}
      {cabecalho && <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 flex flex-wrap items-start gap-2 [&>*]:pointer-events-auto" data-canvas-ui>{cabecalho}</div>}

      {!compacto && <div className="ecos-canvas-barra bottom-3 left-1/2 -translate-x-1/2" data-canvas-ui role="toolbar" aria-label="Ferramentas do canvas">
        <BotaoBarra rotulo="Mover (arrastar a mesa)" icone={Hand} ativo={ferramenta === "mover"} onClick={() => setFerramenta("mover")} />
        <BotaoBarra rotulo="Selecionar em área (ou Shift + arrastar)" icone={BoxSelect} ativo={ferramenta === "selecionar"} onClick={() => setFerramenta("selecionar")} />
        <span className="ecos-canvas-barra__sep" aria-hidden />
        {centroValido && aoSairFoco && <><button type="button" className="ecos-canvas-barra__botao gap-1.5 !flex px-3" onClick={aoSairFoco} title="Voltar à mesa inteira"><LogOut size={15} />Sair do foco</button><span className="ecos-canvas-barra__sep" aria-hidden /></>}
        {!centroValido && MODOS.map((m) => <BotaoBarra key={m.valor} rotulo={`${m.rotulo} — ${m.dica}`} icone={m.icone} ativo={modo === m.valor} onClick={() => alterarPrefs({ agrupamento: m.valor })} />)}
        <span className="ecos-canvas-barra__sep" aria-hidden />
        {(() => {
          const i = ESTILOS.findIndex((e) => e.valor === prefs.estiloLinha);
          const prox = ESTILOS[(i + 1) % ESTILOS.length];
          const atual = ESTILOS[Math.max(0, i)];
          return <BotaoBarra rotulo={`${atual.rotulo} (trocar para ${prox.rotulo.toLowerCase()})`} icone={atual.icone} onClick={() => alterarPrefs({ estiloLinha: prox.valor })} />;
        })()}
        <span className="ecos-canvas-barra__sep" aria-hidden />
        <BotaoBarra rotulo="Afastar" icone={Minus} onClick={() => motor.current?.zoomPor(0.8)} />
        <button type="button" className="ecos-canvas-barra__botao min-w-[52px]" onClick={() => motor.current?.zoomPor(1 / (motor.current?.cam.z ?? 1))} title="Voltar a 100%">{Math.round(zoom * 100)}%</button>
        <BotaoBarra rotulo="Aproximar" icone={Plus} onClick={() => motor.current?.zoomPor(1.25)} />
        <BotaoBarra rotulo="Enquadrar tudo (F)" icone={Maximize} onClick={() => motor.current?.enquadrar()} />
        <span className="ecos-canvas-barra__sep" aria-hidden />
        <BotaoBarra rotulo="Configurações do canvas" icone={Settings2} onClick={() => navigate("/configuracoes/canvas")} />
      </div>}

      {menu && itensMenu.length > 0 && createPortal(
        <div data-canvas-ui><MenuExplorador x={menu.x} y={menu.y} rotulo={menu.aresta ? "Ligação" : menu.id ? porId.get(menu.id)?.titulo ?? "Item" : "Canvas"} itens={itensMenu} aoFechar={() => { setMenu(null); motor.current?.definirArestaFoco(null); }} /></div>,
        document.body,
      )}
    </div>
  );
}

function BotaoBarra({ rotulo, icone: Icone, ativo, onClick }: { rotulo: string; icone: LucideIcon; ativo?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="ecos-canvas-barra__botao" aria-label={rotulo} title={rotulo} aria-pressed={ativo === undefined ? undefined : ativo} onClick={onClick}>
      <Icone size={16} strokeWidth={1.8} />
    </button>
  );
}
