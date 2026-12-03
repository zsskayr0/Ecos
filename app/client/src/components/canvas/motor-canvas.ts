import { movimentoReduzido } from "@/lib/movimento";
import {
  caminhoLigacao, distanciaAoCaminho, ladosDaLigacao, pontoDaPorta, pontoNoCaminho, suavizar, tamanhoDo, uniao, type Comando,
} from "./geometria";
import { IndiceEspacial } from "./indice-espacial";
import { rotear, type PedidoRota, type ResultadoRotas, type Trecho } from "./roteamento";
import type { ArestaCanvas, DensidadeCartao, EstiloLinha, Grupo, NoCanvas, Ponto, Retangulo, ResultadoLayout, Tamanho, TipoArestaCanvas, TipoNoCanvas } from "./tipos";

/**
 * Motor do Canvas: câmera, desenho (fundo pontilhado e linhas em Canvas 2D) e entrada (mouse, caneta, toque).
 * Os cartões são DOM (React), mas o motor é quem escreve a posição deles — React só decide QUAIS existem
 * (os visíveis, via `aoVisiveis`). Assim arrastar e animar não passam pelo React a cada quadro.
 *
 * Câmera: tela = mundo * z + (x, y).
 */

export interface ConfigMotor {
  estiloLinha: EstiloLinha;
  densidade: DensidadeCartao;
  setas: boolean;
  particulas: boolean;
  grade: boolean;
  gradeEspaco: number;
  imaGrade: boolean;
  brilho: number;
}

export interface EventosMotor {
  /** Quais cartões devem existir no DOM. `lod` = afastado demais: os cartões são desenhados no canvas. */
  aoVisiveis(ids: string[], lod: boolean): void;
  aoSelecao(ids: string[]): void;
  aoAbrir(id: string, direto: boolean): void;
  aoMenu?(id: string | null, x: number, y: number): void;
  /** Fim de um arrasto de cartões e/ou molduras: posições absolutas finais. */
  aoMoverFim?(cartoes: Map<string, Ponto>, molduras: Map<string, Ponto>): void;
  /** Soltou uma linha de porta em outro cartão. */
  aoConectar?(origem: string, destino: string): void;
  aoClicarAresta?(aresta: ArestaCanvas, x: number, y: number): void;
  aoCamera?(cam: Camera): void;
}

export interface Camera { x: number; y: number; z: number }

export const Z_MIN = 0.08;
export const Z_MAX = 3;
/** Abaixo disso (ou com cartões demais na tela) os cartões saem do DOM e viram desenho. */
const Z_LOD = 0.42;
const MAX_DOM = 420;
const DURACAO_LAYOUT = 460;
const DURACAO_CAMERA = 420;
const RAIO_IMA = 56;

type Arrasto =
  | { tipo: "pan"; id: number; x0: number; y0: number; cx0: number; cy0: number; amostras: { t: number; x: number; y: number }[] }
  | { tipo: "cartoes"; id: number; x0: number; y0: number; ids: string[]; origens: Map<string, Ponto>; molduras: Map<string, Ponto>; moveu: boolean; alvo: string; toque: boolean; fixo?: boolean }
  | { tipo: "laco"; id: number; x0: number; y0: number; x1: number; y1: number; somar: boolean; base: Set<string> }
  | { tipo: "ligar"; id: number; origem: string; x: number; y: number; alvo: string | null };

const CORES_TIPO: Record<TipoNoCanvas, string> = { nota: "--ecos-canvas-nota", tarefa: "--ecos-canvas-tarefa", tag: "--ecos-canvas-tag", arquivo: "--ecos-canvas-arquivo", evento: "--ecos-canvas-evento", link: "--ecos-canvas-link" };
const CORES_ARESTA: Record<TipoArestaCanvas, string> = {
  wikilink: "--ecos-canvas-aresta-wikilink", tag: "--ecos-canvas-aresta-tag", evento_nota: "--ecos-canvas-aresta-evento",
  evento_tarefa: "--ecos-canvas-aresta-evento", anexo: "--ecos-canvas-aresta-anexo",
};

export const chaveDaAresta = (a: ArestaCanvas) => `${a.origem}→${a.destino}→${a.tipo}`;

export class MotorCanvas {
  private ctxFundo: CanvasRenderingContext2D;
  private ctxLinhas: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  cam: Camera = { x: 0, y: 0, z: 1 };
  private camAnim: { de: Camera; para: Camera; t0: number } | null = null;
  private inercia: { vx: number; vy: number; t: number } | null = null;

  private nos = new Map<string, NoCanvas>();
  private tam = new Map<string, Tamanho>();
  private arestas: ArestaCanvas[] = [];
  private vizinhos = new Map<string, Set<string>>();
  private grau = new Map<string, number>();
  private grauMax = 0;
  /** Ligações recém-criadas: desenhadas "crescendo" da origem ao destino. */
  private nascendo = new Map<string, number>();
  private chavesArestas = new Set<string>();
  private arestaFoco: string | null = null;
  /** Circuito roteado (troncos): rotas por aresta e trechos mesclados; inválido enquanto algo se mexe. */
  private rotas: Map<string, Comando[]> | null = null;
  private trechos: Trecho[] = [];
  private rotasValidas = false;
  private rotasT0 = 0;
  private seqRota = 0;
  private timerRota = 0;
  private worker: Worker | null = null;
  private semWorker = false;
  private pos = new Map<string, Ponto>();
  private grupos: Grupo[] = [];
  private grupoDoCartao = new Map<string, string>();
  private animLayout: { de: Map<string, Ponto>; para: Map<string, Ponto>; gDe: Map<string, Retangulo>; gPara: Map<string, Retangulo>; t0: number } | null = null;

  private cartoes = new Map<string, HTMLElement>();
  private molduras = new Map<string, HTMLElement>();
  private indice = new IndiceEspacial();
  private selecao = new Set<string>();
  private hover: string | null = null;
  private lod = false;
  private chaveVisiveis = "";
  private ultimosVisiveis: string[] = [];

  private cores: Record<string, string> = {};
  private halos = new Map<string, HTMLCanvasElement>();
  private raf = 0;
  private sujoFundo = true;
  private sujoLinhas = true;
  private sujoVisiveis = true;
  private ponteiros = new Map<number, { x: number; y: number; tipo: string }>();
  private pinca: { d0: number; z0: number; mx: number; my: number; cx0: number; cy0: number } | null = null;
  private arrasto: Arrasto | null = null;
  private ultimoToque: { id: string; t: number; x: number; y: number } | null = null;
  private toqueLongo = 0;
  private obsTema: MutationObserver;
  private obsTamanho: ResizeObserver;
  private destruido = false;
  ferramenta: "mover" | "selecionar" = "mover";

  constructor(
    private raiz: HTMLElement,
    private fundo: HTMLCanvasElement,
    private linhas: HTMLCanvasElement,
    private mundo: HTMLElement,
    private ev: EventosMotor,
    private cfg: ConfigMotor,
  ) {
    const a = fundo.getContext("2d"), b = linhas.getContext("2d");
    if (!a || !b) throw new Error("Canvas 2D indisponível");
    this.ctxFundo = a;
    this.ctxLinhas = b;
    this.lerCores();
    this.obsTema = new MutationObserver(() => { this.lerCores(); this.sujoFundo = this.sujoLinhas = true; this.agendar(); });
    this.obsTema.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-contraste"] });
    this.obsTamanho = new ResizeObserver(() => this.redimensionar());
    this.obsTamanho.observe(raiz);
    this.redimensionar();
    this.ligarEventos();
  }

  /* ------------------------------------------------------------ API */

  definirConfig(cfg: ConfigMotor) {
    const mudouTam = cfg.densidade !== this.cfg.densidade;
    const mudouEstilo = cfg.estiloLinha !== this.cfg.estiloLinha;
    this.cfg = cfg;
    if (mudouTam) this.rotasValidas = false;
    if (mudouTam || mudouEstilo) this.pedirRotas();
    if (mudouTam) for (const [id, no] of this.nos) this.tam.set(id, tamanhoDo(no, cfg.densidade));
    this.sujoFundo = this.sujoLinhas = this.sujoVisiveis = true;
    this.agendar();
  }

  definirDados(nos: NoCanvas[], arestas: ArestaCanvas[]) {
    this.nos = new Map(nos.map((n) => [n.id, n]));
    this.tam = new Map(nos.map((n) => [n.id, tamanhoDo(n, this.cfg.densidade)]));
    this.arestas = arestas.filter((a) => a.origem !== a.destino && this.nos.has(a.origem) && this.nos.has(a.destino));
    const chaves = new Set(this.arestas.map(chaveDaAresta));
    if (this.chavesArestas.size && !movimentoReduzido()) {
      const agora = performance.now();
      for (const k of chaves) if (!this.chavesArestas.has(k)) this.nascendo.set(k, agora);
    }
    this.chavesArestas = chaves;
    this.vizinhos = new Map();
    this.grau = new Map(nos.map((n) => [n.id, 0]));
    for (const a of this.arestas) {
      (this.vizinhos.get(a.origem) ?? this.vizinhos.set(a.origem, new Set()).get(a.origem)!).add(a.destino);
      (this.vizinhos.get(a.destino) ?? this.vizinhos.set(a.destino, new Set()).get(a.destino)!).add(a.origem);
    }
    for (const [id, s] of this.vizinhos) this.grau.set(id, s.size);
    this.grauMax = Math.max(0, ...this.grau.values());
    this.pedirRotas();
    for (const id of [...this.selecao]) if (!this.nos.has(id)) this.selecao.delete(id);
    this.sujoLinhas = this.sujoVisiveis = true;
    this.agendar();
  }

  /** Aplica um layout; com `animar`, cada cartão e moldura desliza da posição atual até a nova. */
  definirLayout(layout: ResultadoLayout, grupoDoCartao: Map<string, string>, animar: boolean) {
    const gAntes = new Map(this.grupos.map((g) => [g.chave, g.ret]));
    this.grupos = layout.grupos;
    this.grupoDoCartao = grupoDoCartao;
    const anima = animar && !movimentoReduzido() && this.pos.size > 0;
    if (anima) {
      const de = new Map<string, Ponto>();
      for (const [id, p] of layout.pos) de.set(id, this.pos.get(id) ?? p);
      const gDe = new Map<string, Retangulo>();
      for (const g of layout.grupos) {
        const antes = gAntes.get(g.chave);
        if (antes) gDe.set(g.chave, antes);
        else {
          // Moldura nova nasce do tamanho do próprio conteúdo antigo (encolhida no centro).
          gDe.set(g.chave, { x: g.ret.x + g.ret.w / 2, y: g.ret.y + g.ret.h / 2, w: 0, h: 0 });
        }
      }
      this.animLayout = { de, para: new Map(layout.pos), gDe, gPara: new Map(layout.grupos.map((g) => [g.chave, g.ret])), t0: performance.now() };
    } else {
      this.animLayout = null;
      this.pos = new Map(layout.pos);
    }
    this.reconstruirIndice(layout.pos);
    this.escreverTudo();
    // Posições mudaram: as rotas antigas apontariam para o lugar errado.
    this.rotasValidas = false;
    this.pedirRotas();
    this.sujoLinhas = this.sujoVisiveis = true;
    this.agendar();
  }

  registrarCartao(id: string, el: HTMLElement | null) {
    if (!el) { this.cartoes.delete(id); return; }
    this.cartoes.set(id, el);
    this.escreverCartao(id, el);
  }

  registrarMoldura(chave: string, el: HTMLElement | null) {
    if (!el) { this.molduras.delete(chave); return; }
    this.molduras.set(chave, el);
    const g = this.grupos.find((x) => x.chave === chave);
    if (g) this.escreverMoldura(el, this.retMolduraAtual(g));
  }

  definirSelecao(ids: Iterable<string>, avisar = false) {
    this.selecao = new Set([...ids].filter((id) => this.nos.has(id)));
    this.sujoLinhas = true;
    this.agendar();
    if (avisar) this.ev.aoSelecao([...this.selecao]);
  }

  /** Realça uma ligação (clicada); `null` limpa. */
  definirArestaFoco(a: ArestaCanvas | null) {
    this.arestaFoco = a ? chaveDaAresta(a) : null;
    this.sujoLinhas = true;
    this.agendar();
  }

  /** Leva o cartão para o meio da tela, sem mudar o zoom. */
  centralizar(id: string) {
    const r = this.retDe(id, true);
    if (!r || !this.w) return;
    const z = this.cam.z;
    this.irPara({ z, x: this.w / 2 - (r.x + r.w / 2) * z, y: this.h / 2 - (r.y + r.h / 2) * z });
  }

  /** Enquadra tudo (ou só os ids dados). */
  enquadrar(animar = true, ids?: string[]) {
    const rets: Retangulo[] = [];
    if (ids?.length) for (const id of ids) { const r = this.retDe(id, true); if (r) rets.push(r); }
    else {
      for (const id of this.nos.keys()) { const r = this.retDe(id, true); if (r) rets.push(r); }
      for (const g of this.grupos) rets.push(g.ret);
    }
    const u = uniao(rets);
    if (!u || !this.w || !this.h) return;
    const margem = 64;
    const z = Math.max(Z_MIN, Math.min(ids?.length === 1 ? 1.1 : 1, (this.w - margem * 2) / Math.max(u.w, 1), (this.h - margem * 2) / Math.max(u.h, 1)));
    this.irPara({ z, x: this.w / 2 - (u.x + u.w / 2) * z, y: this.h / 2 - (u.y + u.h / 2) * z }, animar);
  }

  zoomPor(fator: number, cx = this.w / 2, cy = this.h / 2, animar = true) {
    const c = this.camAnim?.para ?? this.cam;
    const z = Math.max(Z_MIN, Math.min(Z_MAX, c.z * fator));
    const k = z / c.z;
    this.irPara({ z, x: cx - (cx - c.x) * k, y: cy - (cy - c.y) * k }, animar);
  }

  definirCamera(cam: Camera) {
    this.cam = { ...cam, z: Math.max(Z_MIN, Math.min(Z_MAX, cam.z)) };
    this.camAnim = null;
    this.mudouCamera();
  }

  irPara(cam: Camera, animar = true) {
    if (!animar || movimentoReduzido()) { this.definirCamera(cam); return; }
    this.camAnim = { de: { ...this.cam }, para: cam, t0: performance.now() };
    this.inercia = null;
    this.agendar();
  }

  /** Posição absoluta atual de cada cartão (para salvar ou conectar). */
  posicao(id: string): Ponto | undefined { return this.pos.get(id); }
  get gruposAtuais() { return this.grupos; }

  destruir() {
    this.destruido = true;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.toqueLongo);
    this.obsTema.disconnect();
    this.obsTamanho.disconnect();
    this.desligarEventos();
    window.clearTimeout(this.timerRota);
    this.worker?.terminate();
  }

  /* ------------------------------------------------------------ estado interno */

  private lerCores() {
    const cs = getComputedStyle(this.raiz);
    const ler = (v: string, f: string) => cs.getPropertyValue(v).trim() || f;
    this.cores = {
      ponto: ler("--ecos-canvas-ponto", "rgba(168,184,208,.16)"),
      pontoForte: ler("--ecos-canvas-ponto-forte", "rgba(168,184,208,.3)"),
      cartao: ler("--ecos-canvas-cartao", "rgba(13,13,13,.8)"),
      borda: ler("--ecos-border", "#2a2a2a"),
      texto: ler("--ecos-text-primary", "#e8eff8"),
      moldura: ler("--ecos-canvas-moldura-borda", "rgba(143,180,220,.16)"),
    };
    for (const [t, v] of Object.entries(CORES_TIPO)) this.cores[`no:${t}`] = ler(v, "#7dd3fc");
    for (const [t, v] of Object.entries(CORES_ARESTA)) this.cores[`ar:${t}`] = ler(v, "#8fb4dc");
    this.halos.clear();
  }

  /** Halo pré-desenhado por cor: desenhar milhares de gradientes por quadro seria caro; uma imagem escalada não é. */
  private halo(cor: string): HTMLCanvasElement {
    let c = this.halos.get(cor);
    if (c) return c;
    c = document.createElement("canvas");
    c.width = c.height = 128;
    const x = c.getContext("2d")!;
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, cor);
    g.addColorStop(1, "transparent");
    x.globalAlpha = 0.9;
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    this.halos.set(cor, c);
    return c;
  }

  private redimensionar() {
    const r = this.raiz.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = r.width;
    this.h = r.height;
    for (const c of [this.fundo, this.linhas]) {
      c.width = Math.max(1, Math.round(r.width * this.dpr));
      c.height = Math.max(1, Math.round(r.height * this.dpr));
      c.style.width = `${r.width}px`;
      c.style.height = `${r.height}px`;
    }
    this.sujoFundo = this.sujoLinhas = this.sujoVisiveis = true;
    this.agendar();
  }

  private reconstruirIndice(pos: Map<string, Ponto>) {
    this.indice.limpar();
    for (const [id, p] of pos) {
      const t = this.tam.get(id);
      if (t) this.indice.definir(id, { x: p.x, y: p.y, w: t.w, h: t.h });
    }
  }

  private retDe(id: string, final = false): Retangulo | null {
    const p = final ? this.animLayout?.para.get(id) ?? this.pos.get(id) : this.pos.get(id);
    const t = this.tam.get(id);
    return p && t ? { x: p.x, y: p.y, w: t.w, h: t.h } : null;
  }

  private retMolduraAtual(g: Grupo): Retangulo {
    const a = this.animLayout;
    if (!a) return g.ret;
    const de = a.gDe.get(g.chave) ?? g.ret;
    const k = suavizar((performance.now() - a.t0) / DURACAO_LAYOUT);
    return { x: de.x + (g.ret.x - de.x) * k, y: de.y + (g.ret.y - de.y) * k, w: de.w + (g.ret.w - de.w) * k, h: de.h + (g.ret.h - de.h) * k };
  }

  private escreverCartao(id: string, el: HTMLElement) {
    const p = this.pos.get(id);
    if (p) el.style.transform = `translate3d(${p.x}px,${p.y}px,0)`;
  }

  private escreverMoldura(el: HTMLElement, r: Retangulo) {
    el.style.transform = `translate3d(${r.x}px,${r.y}px,0)`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
  }

  private escreverTudo() {
    for (const [id, el] of this.cartoes) this.escreverCartao(id, el);
    for (const g of this.grupos) { const el = this.molduras.get(g.chave); if (el) this.escreverMoldura(el, this.retMolduraAtual(g)); }
  }

  private mudouCamera() {
    this.sujoFundo = this.sujoLinhas = this.sujoVisiveis = true;
    this.agendar();
  }

  private agendar() {
    if (!this.raf && !this.destruido) this.raf = requestAnimationFrame(this.quadro);
  }

  /* ------------------------------------------------------------ rotas em circuito */

  private pedirRotas() {
    window.clearTimeout(this.timerRota);
    if (this.cfg.estiloLinha !== "circuito") { this.rotasValidas = false; this.rotas = null; this.trechos = []; return; }
    this.timerRota = window.setTimeout(() => this.calcularRotas(), 140);
  }

  private calcularRotas() {
    if (this.destruido) return;
    // Só com tudo parado: no meio de animação ou arrasto, tenta de novo logo depois.
    if (this.animLayout || (this.arrasto?.tipo === "cartoes" && this.arrasto.moveu)) { this.pedirRotas(); return; }
    const cartoes: Retangulo[] = [];
    for (const id of this.nos.keys()) { const r = this.retDe(id); if (r) cartoes.push(r); }
    const pedidos: PedidoRota[] = [];
    for (const a of this.arestas) {
      const ra = this.retDe(a.origem), rb = this.retDe(a.destino);
      if (ra && rb) pedidos.push({ chave: chaveDaAresta(a), tipo: a.tipo, a: ra, b: rb, destino: a.destino });
    }
    const seq = ++this.seqRota;
    if (!this.worker && !this.semWorker) {
      try {
        this.worker = new Worker(new URL("./roteador.worker.ts", import.meta.url), { type: "module" });
        this.worker.onmessage = (e: MessageEvent<ResultadoRotas & { seq: number }>) => this.aplicarRotas(e.data.seq, e.data);
        this.worker.onerror = () => { this.semWorker = true; this.worker?.terminate(); this.worker = null; this.calcularRotas(); };
      } catch { this.semWorker = true; }
    }
    if (this.worker) this.worker.postMessage({ seq, cartoes, pedidos });
    else this.aplicarRotas(seq, rotear(cartoes, pedidos));
  }

  private aplicarRotas(seq: number, r: ResultadoRotas) {
    if (seq !== this.seqRota || this.destruido || this.cfg.estiloLinha !== "circuito") return;
    if (this.animLayout || (this.arrasto?.tipo === "cartoes" && this.arrasto.moveu)) { this.pedirRotas(); return; }
    this.rotas = new Map(Object.entries(r.rotas).map(([k, pts]) => [k, pts.map((p, i): Comando => (i === 0 ? { c: "M", x: p.x, y: p.y } : { c: "L", x: p.x, y: p.y }))]));
    this.trechos = r.trechos;
    const eraValida = this.rotasValidas;
    this.rotasValidas = true;
    if (!eraValida) this.rotasT0 = performance.now();
    this.sujoLinhas = true;
    this.agendar();
  }

  /* ------------------------------------------------------------ laço */

  private quadro = (agora: number) => {
    this.raf = 0;
    let continuar = false;

    if (this.camAnim) {
      const k = suavizar((agora - this.camAnim.t0) / DURACAO_CAMERA);
      const { de, para } = this.camAnim;
      // Zoom interpolado em escala log: aproximar e afastar parecem igualmente rápidos.
      const z = Math.exp(Math.log(de.z) + (Math.log(para.z) - Math.log(de.z)) * k);
      const f = (z - de.z) / ((para.z - de.z) || 1);
      this.cam = para.z === de.z
        ? { z, x: de.x + (para.x - de.x) * k, y: de.y + (para.y - de.y) * k }
        : { z, x: de.x + (para.x - de.x) * f, y: de.y + (para.y - de.y) * f };
      if (k >= 1) { this.cam = { ...para }; this.camAnim = null; this.ev.aoCamera?.(this.cam); } else continuar = true;
      this.sujoFundo = this.sujoLinhas = this.sujoVisiveis = true;
    }

    if (this.inercia) {
      const dt = Math.min(48, agora - this.inercia.t);
      this.inercia.t = agora;
      this.cam = { ...this.cam, x: this.cam.x + this.inercia.vx * dt, y: this.cam.y + this.inercia.vy * dt };
      const atrito = Math.pow(0.94, dt / 16);
      this.inercia.vx *= atrito;
      this.inercia.vy *= atrito;
      if (Math.hypot(this.inercia.vx, this.inercia.vy) < 0.02) { this.inercia = null; this.ev.aoCamera?.(this.cam); } else continuar = true;
      this.sujoFundo = this.sujoLinhas = this.sujoVisiveis = true;
    }

    if (this.animLayout) {
      const a = this.animLayout;
      const k = suavizar((agora - a.t0) / DURACAO_LAYOUT);
      for (const [id, para] of a.para) {
        const de = a.de.get(id) ?? para;
        this.pos.set(id, { x: de.x + (para.x - de.x) * k, y: de.y + (para.y - de.y) * k });
      }
      if (k >= 1) { this.pos = new Map(a.para); this.animLayout = null; this.pedirRotas(); } else continuar = true;
      this.escreverTudo();
      this.sujoLinhas = this.sujoVisiveis = true;
    }

    this.aplicarCamera();
    if (this.sujoVisiveis) this.atualizarVisiveis();
    if (this.sujoFundo) this.desenharFundo();
    const particulas = this.cfg.particulas && (this.selecao.size > 0 || this.hover !== null) && !movimentoReduzido() && !this.lod;
    if (this.sujoLinhas || particulas || this.arrasto?.tipo === "laco" || this.arrasto?.tipo === "ligar") this.desenharLinhas(agora);
    if (particulas) continuar = true;
    if (continuar) this.agendar();
  };

  private aplicarCamera() {
    const { x, y, z } = this.cam;
    this.mundo.style.transform = `translate3d(${x}px,${y}px,0) scale(${z})`;
    this.raiz.style.setProperty("--canvas-z", String(z));
    // Títulos de moldura acompanham o zoom como os cartões; só crescem quando o texto ficaria ilegível (z < 0,5).
    this.raiz.style.setProperty("--canvas-titulo", String(Math.min(5, Math.max(1, 0.55 / z))));
    // Visão de pastas: afastado, cartões viram blocos sem texto e só os nomes das pastas aparecem.
    this.raiz.toggleAttribute("data-longe", z < 0.45);
  }

  private visaoMundo(margemPx = 0): Retangulo {
    const { x, y, z } = this.cam;
    return { x: (-x - margemPx) / z, y: (-y - margemPx) / z, w: (this.w + margemPx * 2) / z, h: (this.h + margemPx * 2) / z };
  }

  private atualizarVisiveis() {
    this.sujoVisiveis = false;
    let ids = this.indice.consultar(this.visaoMundo(160));
    if (this.animLayout) ids = [...new Set([...ids, ...this.ultimosVisiveis.filter((id) => this.nos.has(id))])];
    const lod = this.cam.z < Z_LOD || ids.length > MAX_DOM;
    // Quem está sendo arrastado nunca some do DOM no meio do gesto.
    if (this.arrasto?.tipo === "cartoes") for (const id of this.arrasto.ids) if (!ids.includes(id)) ids.push(id);
    const lista = lod ? [] : ids;
    const chave = `${lod}|${[...lista].sort().join(",")}`;
    if (lod !== this.lod) { this.lod = lod; this.sujoLinhas = true; }
    this.ultimosVisiveis = ids;
    if (chave === this.chaveVisiveis) return;
    this.chaveVisiveis = chave;
    this.ev.aoVisiveis(lista, lod);
  }

  /* ------------------------------------------------------------ desenho */

  private desenharFundo() {
    this.sujoFundo = false;
    const c = this.ctxFundo;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.fundo.width, this.fundo.height);
    if (!this.cfg.grade) return;
    const { x, y, z } = this.cam;
    // Dois níveis: o fino aparece aos poucos ao aproximar; o grosso (4×) segura a textura de longe.
    let base = this.cfg.gradeEspaco;
    while (base * z < 14) base *= 4;
    const niveis: [number, number, string][] = [];
    const fino = base * z;
    niveis.push([base, Math.min(1, Math.max(0, (fino - 14) / 14)), this.cores.ponto]);
    niveis.push([base * 4, 1, this.cores.pontoForte]);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const [passoMundo, alfa, cor] of niveis) {
      if (alfa <= 0.01) continue;
      const passo = passoMundo * z;
      const r = Math.max(0.7, Math.min(1.5, passo / 22));
      const ox = ((x % passo) + passo) % passo, oy = ((y % passo) + passo) % passo;
      c.globalAlpha = alfa;
      c.fillStyle = cor;
      c.beginPath();
      for (let px = ox; px < this.w; px += passo) for (let py = oy; py < this.h; py += passo) c.rect(px - r / 2, py - r / 2, r, r);
      c.fill();
    }
    c.globalAlpha = 1;
  }

  private caminhoDaAresta(a: ArestaCanvas): { cmds: Comando[]; p1: Ponto; lado1: string } | null {
    if (this.rotasValidas && this.rotas) {
      const cmds = this.rotas.get(chaveDaAresta(a));
      if (cmds) { const f = cmds[cmds.length - 1] as { x: number; y: number }; return { cmds, p1: { x: f.x, y: f.y }, lado1: "" }; }
    }
    const ra = this.retDe(a.origem), rb = this.retDe(a.destino);
    if (!ra || !rb) return null;
    const [la, lb] = ladosDaLigacao(ra, rb);
    const p0 = pontoDaPorta(ra, la), p1 = pontoDaPorta(rb, lb);
    return { cmds: caminhoLigacao(p0, la, p1, lb, this.cfg.estiloLinha), p1, lado1: lb };
  }

  private tracar(alvo: Path2D | CanvasRenderingContext2D, cmds: Comando[]) {
    for (const c of cmds) {
      if (c.c === "M") alvo.moveTo(c.x, c.y);
      else if (c.c === "L") alvo.lineTo(c.x, c.y);
      else if (c.c === "Q") alvo.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
      else alvo.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    }
  }

  private desenharLinhas(agora: number) {
    this.sujoLinhas = false;
    const c = this.ctxLinhas;
    const { x, y, z } = this.cam;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.linhas.width, this.linhas.height);
    c.setTransform(this.dpr * z, 0, 0, this.dpr * z, this.dpr * x, this.dpr * y);
    const visao = this.visaoMundo(40);
    const foco = new Set<string>(this.selecao);
    if (this.hover) foco.add(this.hover);
    const temFoco = foco.size > 0;
    const px = 1 / z;

    // Molduras no modo distante: só o contorno (o DOM delas continua, mas o título já basta).
    // Linhas comuns: um Path2D por tipo — um único stroke por cor em vez de um por aresta.
    const porTipo = new Map<string, Path2D>();
    const pontas = new Map<string, Path2D>();
    const destaque: { a: ArestaCanvas; cmds: Comando[] }[] = [];
    const crescendo: { a: ArestaCanvas; cmds: Comando[]; k: number }[] = [];
    for (const a of this.arestas) {
      const ra = this.retDe(a.origem), rb = this.retDe(a.destino);
      if (!ra || !rb) continue;
      const bx0 = Math.min(ra.x, rb.x) - 240, by0 = Math.min(ra.y, rb.y) - 240;
      const bx1 = Math.max(ra.x + ra.w, rb.x + rb.w) + 240, by1 = Math.max(ra.y + ra.h, rb.y + rb.h) + 240;
      if (bx1 < visao.x || by1 < visao.y || bx0 > visao.x + visao.w || by0 > visao.y + visao.h) continue;
      const cam = this.caminhoDaAresta(a)!;
      const chave = chaveDaAresta(a);
      const t0 = this.nascendo.get(chave);
      if (t0 !== undefined) {
        const k = suavizar((agora - t0) / 520);
        if (k < 1) { crescendo.push({ a, cmds: cam.cmds, k }); continue; }
        this.nascendo.delete(chave);
      }
      if (chave === this.arestaFoco || (temFoco && (foco.has(a.origem) || foco.has(a.destino)))) { destaque.push({ a, cmds: cam.cmds }); continue; }
      const roteada = this.rotasValidas && !!this.rotas?.has(chave);
      let p = porTipo.get(a.tipo);
      if (!p) porTipo.set(a.tipo, (p = new Path2D()));
      if (!roteada) this.tracar(p, cam.cmds);
      if (z > 0.45) {
        let q = pontas.get(a.tipo);
        if (!q) pontas.set(a.tipo, (q = new Path2D()));
        const ini = cam.cmds[0] as { x: number; y: number };
        q.moveTo(ini.x + 2.6 * px, ini.y); q.arc(ini.x, ini.y, 2.6 * px, 0, Math.PI * 2);
        q.moveTo(cam.p1.x + 2.6 * px, cam.p1.y); q.arc(cam.p1.x, cam.p1.y, 2.6 * px, 0, Math.PI * 2);
      }
      if (this.cfg.setas) this.seta(p, cam.cmds, px);
    }
    c.lineCap = "round";
    c.lineJoin = "round";
    // Circuito roteado: trilhas únicas, mais grossas onde várias ligações dividem o caminho (troncos).
    if (this.rotasValidas && this.trechos.length) {
      const fade = suavizar((agora - this.rotasT0) / 320);
      if (fade < 1) this.agendar();
      const grupos = new Map<string, { tipo: string; n: number; p: Path2D }>();
      for (const t of this.trechos) {
        if (Math.max(t.x1, t.x2) < visao.x || Math.min(t.x1, t.x2) > visao.x + visao.w || Math.max(t.y1, t.y2) < visao.y || Math.min(t.y1, t.y2) > visao.y + visao.h) continue;
        const n = Math.min(t.n, 12);
        const k = `${t.tipo}|${n}`;
        let g = grupos.get(k);
        if (!g) grupos.set(k, (g = { tipo: t.tipo, n, p: new Path2D() }));
        g.p.moveTo(t.x1, t.y1);
        g.p.lineTo(t.x2, t.y2);
      }
      for (const { tipo, n, p } of grupos.values()) {
        const larg = 1.3 + 1.25 * Math.sqrt(n - 1);
        c.strokeStyle = this.cores[`ar:${tipo}`];
        c.globalAlpha = (temFoco ? 0.14 : this.lod ? 0.4 : 0.62) * fade;
        c.lineWidth = larg * px;
        c.stroke(p);
      }
    }
    for (const [tipo, p] of porTipo) {
      c.strokeStyle = this.cores[`ar:${tipo}`];
      c.globalAlpha = temFoco ? 0.14 : this.lod ? 0.32 : 0.5;
      c.lineWidth = 1.3 * px;
      c.stroke(p);
      const q = pontas.get(tipo);
      if (q) { c.fillStyle = this.cores[`ar:${tipo}`]; c.fill(q); }
    }

    // Em destaque: halo largo e fraco + linha firme + partículas correndo da origem ao destino.
    for (const { a, cmds } of destaque) {
      const cor = this.cores[`ar:${a.tipo}`];
      const p = new Path2D();
      this.tracar(p, cmds);
      if (this.cfg.setas) this.seta(p, cmds, px);
      c.strokeStyle = cor;
      c.globalAlpha = 0.95;
      c.lineWidth = 2 * px;
      c.stroke(p);
      if (this.cfg.particulas && !movimentoReduzido() && !this.lod) {
        c.fillStyle = cor;
        for (let i = 0; i < 3; i++) {
          const t = ((agora / 1800) + i / 3) % 1;
          const q = pontoNoCaminho(cmds, t);
          c.globalAlpha = Math.sin(t * Math.PI) * 0.95;
          c.beginPath();
          c.arc(q.x, q.y, 2.8 * px, 0, Math.PI * 2);
          c.fill();
        }
      }
      const ini = cmds[0] as { x: number; y: number }, fim = cmds[cmds.length - 1] as { x: number; y: number };
      c.globalAlpha = 1;
      c.fillStyle = cor;
      c.beginPath(); c.arc(ini.x, ini.y, 3.4 * px, 0, Math.PI * 2); c.arc(fim.x, fim.y, 3.4 * px, 0, Math.PI * 2); c.fill();
    }
    // Recém-ligadas: a linha cresce da origem até o destino, com uma faísca na ponta.
    for (const { a, cmds, k } of crescendo) {
      const cor = this.cores[`ar:${a.tipo}`];
      const n = 32;
      c.beginPath();
      for (let i = 0; i <= n; i++) {
        const q = pontoNoCaminho(cmds, (i / n) * k);
        if (i === 0) c.moveTo(q.x, q.y); else c.lineTo(q.x, q.y);
      }
      c.strokeStyle = cor;
      c.globalAlpha = 0.25; c.lineWidth = 8 * px; c.stroke();
      c.globalAlpha = 1; c.lineWidth = 2.2 * px; c.stroke();
      const ponta = pontoNoCaminho(cmds, k);
      c.fillStyle = cor;
      c.beginPath(); c.arc(ponta.x, ponta.y, (3 + 3 * (1 - k)) * px, 0, Math.PI * 2); c.fill();
    }
    if (crescendo.length) this.agendar();
    c.globalAlpha = 1;

    if (this.lod) this.desenharCartoesLod(c, visao, foco, z);
    this.desenharGesto(c, px);
  }

  private seta(p: Path2D, cmds: Comando[], px: number) {
    const fim = pontoNoCaminho(cmds, 1), antes = pontoNoCaminho(cmds, 0.97);
    const ang = Math.atan2(fim.y - antes.y, fim.x - antes.x);
    const s = 7 * px;
    p.moveTo(fim.x - Math.cos(ang - 0.45) * s, fim.y - Math.sin(ang - 0.45) * s);
    p.lineTo(fim.x, fim.y);
    p.lineTo(fim.x - Math.cos(ang + 0.45) * s, fim.y - Math.sin(ang + 0.45) * s);
  }

  /** Modo distante: cartão = retângulo arredondado com o halo por conexões, título só se couber. */
  private desenharCartoesLod(c: CanvasRenderingContext2D, visao: Retangulo, foco: Set<string>, z: number) {
    const ids = this.indice.consultar(visao);
    const porTipo = new Map<TipoNoCanvas, Path2D>();
    for (const id of ids) {
      const no = this.nos.get(id), r = this.retDe(id);
      if (!no || !r) continue;
      let p = porTipo.get(no.tipo);
      if (!p) porTipo.set(no.tipo, (p = new Path2D()));
      p.roundRect(r.x, r.y, r.w, r.h, 12);
    }
    for (const [tipo, p] of porTipo) {
      c.globalAlpha = 1;
      c.fillStyle = this.cores.cartao;
      c.fill(p);
      c.fillStyle = this.cores[`no:${tipo}`];
      c.globalAlpha = 0.22;
      c.fill(p);
      c.strokeStyle = this.cores[`no:${tipo}`];
      c.globalAlpha = 0.55;
      c.lineWidth = 1.2 / z;
      c.stroke(p);
    }
    for (const id of foco) {
      const r = this.retDe(id);
      if (!r) continue;
      c.globalAlpha = 1;
      c.strokeStyle = this.cores.texto;
      c.lineWidth = 2 / z;
      c.beginPath(); c.roundRect(r.x - 3 / z, r.y - 3 / z, r.w + 6 / z, r.h + 6 / z, 14); c.stroke();
    }
    // Visão de pastas: sem texto nos cartões quando afastado (só os nomes das pastas).
    if (z >= 0.45 && ids.length < 700) {
      c.globalAlpha = 0.9;
      c.fillStyle = this.cores.texto;
      c.font = `500 ${Math.round(15)}px Inter, system-ui, sans-serif`;
      c.textBaseline = "middle";
      for (const id of ids) {
        const no = this.nos.get(id), r = this.retDe(id);
        if (!no || !r) continue;
        const max = r.w - 28;
        let t = no.titulo;
        if (c.measureText(t).width > max) {
          while (t.length > 1 && c.measureText(`${t}…`).width > max) t = t.slice(0, -1);
          t = `${t}…`;
        }
        c.fillText(t, r.x + 16, r.y + r.h / 2);
      }
    }
    c.globalAlpha = 1;
  }

  /** Laço de seleção e linha viva de conexão (em coordenadas do mundo). */
  private desenharGesto(c: CanvasRenderingContext2D, px: number) {
    const g = this.arrasto;
    if (g?.tipo === "laco") {
      const a = this.paraMundo(g.x0, g.y0), b = this.paraMundo(g.x1, g.y1);
      c.globalAlpha = 0.12;
      c.fillStyle = this.cores["no:nota"];
      c.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      c.globalAlpha = 0.8;
      c.strokeStyle = this.cores["no:nota"];
      c.lineWidth = 1 * px;
      c.setLineDash([5 * px, 4 * px]);
      c.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      c.setLineDash([]);
      c.globalAlpha = 1;
    }
    if (g?.tipo === "ligar") {
      const ra = this.retDe(g.origem);
      if (!ra) return;
      const fimMundo = this.paraMundo(g.x, g.y);
      const rb = g.alvo ? this.retDe(g.alvo) : null;
      const alvoRet = rb ?? { x: fimMundo.x, y: fimMundo.y, w: 0, h: 0 };
      const [la, lb] = ladosDaLigacao(ra, alvoRet);
      const p0 = pontoDaPorta(ra, la), p1 = rb ? pontoDaPorta(rb, lb) : fimMundo;
      const cmds = caminhoLigacao(p0, la, p1, lb, this.cfg.estiloLinha);
      const cor = this.cores["no:" + (this.nos.get(g.origem)?.tipo ?? "nota")];
      const p = new Path2D();
      this.tracar(p, cmds);
      c.strokeStyle = cor;
      c.globalAlpha = 0.25;
      c.lineWidth = 8 * px;
      c.stroke(p);
      c.globalAlpha = 1;
      c.lineWidth = 2.2 * px;
      c.setLineDash(rb ? [] : [6 * px, 5 * px]);
      c.stroke(p);
      c.setLineDash([]);
      c.fillStyle = cor;
      c.beginPath(); c.arc(p0.x, p0.y, 4 * px, 0, Math.PI * 2); c.arc(p1.x, p1.y, (rb ? 5 : 4) * px, 0, Math.PI * 2); c.fill();
    }
  }

  brilho(id: string): number {
    const g = this.grau.get(id) ?? 0;
    if (g <= 0 || this.grauMax <= 0) return 0;
    return Math.min(1, Math.log2(1 + g) / Math.log2(1 + this.grauMax));
  }

  /* ------------------------------------------------------------ entrada */

  private paraMundo(sx: number, sy: number): Ponto {
    return { x: (sx - this.cam.x) / this.cam.z, y: (sy - this.cam.y) / this.cam.z };
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.raiz.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private ligarEventos() {
    const r = this.raiz;
    r.addEventListener("pointerdown", this.aoPressionar);
    r.addEventListener("pointermove", this.aoMover);
    r.addEventListener("pointerup", this.aoSoltar);
    r.addEventListener("pointercancel", this.aoCancelar);
    r.addEventListener("pointerleave", this.aoSairPonteiro);
    r.addEventListener("wheel", this.aoRoda, { passive: false });
    r.addEventListener("contextmenu", this.aoMenuContexto);
    r.addEventListener("keydown", this.aoTecla);
  }

  private desligarEventos() {
    const r = this.raiz;
    r.removeEventListener("pointerdown", this.aoPressionar);
    r.removeEventListener("pointermove", this.aoMover);
    r.removeEventListener("pointerup", this.aoSoltar);
    r.removeEventListener("pointercancel", this.aoCancelar);
    r.removeEventListener("pointerleave", this.aoSairPonteiro);
    r.removeEventListener("wheel", this.aoRoda);
    r.removeEventListener("contextmenu", this.aoMenuContexto);
    r.removeEventListener("keydown", this.aoTecla);
  }

  private cartaoNoPonto(sx: number, sy: number): string | null {
    const m = this.paraMundo(sx, sy);
    return this.indice.noPonto(m.x, m.y);
  }

  /** Ligação sob o ponto (tolerância em pixels de tela), a mais próxima. */
  private arestaNoPonto(sx: number, sy: number): ArestaCanvas | null {
    const m = this.paraMundo(sx, sy);
    const tol = 7 / this.cam.z;
    let melhor: ArestaCanvas | null = null, dist = tol;
    for (const a of this.arestas) {
      const ra = this.retDe(a.origem), rb = this.retDe(a.destino);
      if (!ra || !rb) continue;
      const folga = 260;
      if (m.x < Math.min(ra.x, rb.x) - folga || m.x > Math.max(ra.x + ra.w, rb.x + rb.w) + folga || m.y < Math.min(ra.y, rb.y) - folga || m.y > Math.max(ra.y + ra.h, rb.y + rb.h) + folga) continue;
      const d = distanciaAoCaminho(this.caminhoDaAresta(a)!.cmds, m, 28);
      if (d < dist) { dist = d; melhor = a; }
    }
    return melhor;
  }

  /** Cartão mais próximo do ponto (para o ímã da conexão), dentro do raio em pixels de tela. */
  private cartaoProximo(sx: number, sy: number, excluir: string): string | null {
    const m = this.paraMundo(sx, sy);
    const raio = RAIO_IMA / this.cam.z;
    let melhor: string | null = null, dist = Infinity;
    for (const id of this.indice.consultar({ x: m.x - raio, y: m.y - raio, w: raio * 2, h: raio * 2 })) {
      if (id === excluir) continue;
      const r = this.retDe(id)!;
      const dx = Math.max(r.x - m.x, 0, m.x - (r.x + r.w)), dy = Math.max(r.y - m.y, 0, m.y - (r.y + r.h));
      const d = Math.hypot(dx, dy);
      if (d < dist) { dist = d; melhor = id; }
    }
    return dist <= raio ? melhor : null;
  }

  private aoPressionar = (e: PointerEvent) => {
    // Palma apoiada na tela (contato grande) não conta.
    if (e.pointerType === "touch" && e.width * e.height > 1600) return;
    const alvoEl = e.target as HTMLElement;
    if (alvoEl.closest("[data-canvas-ui]")) return; // barras e painéis por cima do canvas
    this.raiz.focus({ preventScroll: true });
    const { x, y } = this.local(e);
    this.ponteiros.set(e.pointerId, { x, y, tipo: e.pointerType });
    this.inercia = null;
    this.camAnim = null;
    try { this.raiz.setPointerCapture(e.pointerId); } catch { /* ponteiro já liberado */ }

    // Dois dedos: pinça (zoom + pan), cancela qualquer outro gesto.
    if (this.ponteiros.size === 2) {
      window.clearTimeout(this.toqueLongo);
      const [a, b] = [...this.ponteiros.values()];
      this.arrasto = null;
      this.pinca = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: this.cam.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, cx0: this.cam.x, cy0: this.cam.y };
      return;
    }
    if (this.ponteiros.size > 2) return;

    // Botão do meio, botão lateral da caneta ou espaço: sempre pan.
    const panForcado = e.button === 1 || (e.pointerType === "pen" && (e.buttons & 2) !== 0) || this.espacoPressionado;
    const porta = alvoEl.closest<HTMLElement>("[data-canvas-porta]");
    const cabecalho = alvoEl.closest<HTMLElement>("[data-canvas-moldura]");

    if (!panForcado && porta && this.ev.aoConectar) {
      const origem = porta.dataset.canvasPorta!;
      this.arrasto = { tipo: "ligar", id: e.pointerId, origem, x, y, alvo: null };
      this.raiz.setAttribute("data-ligando", "");
      this.agendar();
      return;
    }

    const id = panForcado ? null : this.cartaoNoPonto(x, y);
    if (id && e.button === 0) {
      const somar = e.shiftKey || e.metaKey;
      if (somar) {
        const nova = new Set(this.selecao);
        if (nova.has(id)) nova.delete(id); else nova.add(id);
        this.definirSelecao(nova, true);
      } else if (!this.selecao.has(id)) this.definirSelecao([id], true);
      const ids = this.selecao.has(id) ? [...this.selecao] : [id];
      this.arrasto = { tipo: "cartoes", id: e.pointerId, x0: x, y0: y, ids, origens: new Map(ids.map((i) => [i, { ...this.pos.get(i)! }])), molduras: new Map(), moveu: false, alvo: id, toque: e.pointerType !== "mouse", fixo: !alvoEl.closest("[data-canvas-alca]") };
      if (e.pointerType !== "mouse") {
        this.toqueLongo = window.setTimeout(() => {
          if (this.arrasto?.tipo === "cartoes" && !this.arrasto.moveu) {
            this.arrasto = null;
            navigator.vibrate?.(12);
            const p = this.ponteiros.get(e.pointerId);
            const rr = this.raiz.getBoundingClientRect();
            this.ev.aoMenu?.(id, (p?.x ?? x) + rr.left, (p?.y ?? y) + rr.top);
          }
        }, 520);
      }
      return;
    }

    if (!panForcado && cabecalho && e.button === 0 && alvoEl.closest("[data-canvas-alca]")) {
      // Arrastar a moldura leva o conteúdo (cartões e submolduras) junto.
      const chave = cabecalho.dataset.canvasMoldura!;
      const desc = this.descendentes(chave);
      const ids = [...this.grupoDoCartao].filter(([, g]) => desc.has(g)).map(([i]) => i);
      const molduras = new Map(this.grupos.filter((g) => desc.has(g.chave)).map((g) => [g.chave, { x: g.ret.x, y: g.ret.y }]));
      this.arrasto = { tipo: "cartoes", id: e.pointerId, x0: x, y0: y, ids, origens: new Map(ids.map((i) => [i, { ...this.pos.get(i)! }])), molduras, moveu: false, alvo: "", toque: e.pointerType !== "mouse" };
      return;
    }

    if (!panForcado && e.button === 0 && (this.ferramenta === "selecionar" || e.shiftKey)) {
      this.arrasto = { tipo: "laco", id: e.pointerId, x0: x, y0: y, x1: x, y1: y, somar: e.shiftKey, base: new Set(e.shiftKey ? this.selecao : []) };
      return;
    }

    if (e.button === 0 || panForcado) {
      this.arrasto = { tipo: "pan", id: e.pointerId, x0: x, y0: y, cx0: this.cam.x, cy0: this.cam.y, amostras: [{ t: performance.now(), x, y }] };
      this.raiz.setAttribute("data-panorama", "");
    }
  };

  private descendentes(chave: string): Set<string> {
    const out = new Set([chave]);
    let mudou = true;
    while (mudou) {
      mudou = false;
      for (const g of this.grupos) if (g.pai && out.has(g.pai) && !out.has(g.chave)) { out.add(g.chave); mudou = true; }
    }
    return out;
  }

  private aoMover = (e: PointerEvent) => {
    const { x, y } = this.local(e);
    const p = this.ponteiros.get(e.pointerId);
    if (p) { p.x = x; p.y = y; }

    if (this.pinca && this.ponteiros.size >= 2) {
      const [a, b] = [...this.ponteiros.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const pc = this.pinca;
      const z = Math.max(Z_MIN, Math.min(Z_MAX, pc.z0 * (d / pc.d0)));
      const k = z / pc.z0;
      this.cam = { z, x: mx - (pc.mx - pc.cx0) * k, y: my - (pc.my - pc.cy0) * k };
      this.mudouCamera();
      return;
    }

    const g = this.arrasto;
    if (!g || g.id !== e.pointerId) {
      // Hover (só mouse/caneta pairando): realça as linhas do cartão sob o ponteiro.
      if (e.pointerType !== "touch" && !g) {
        const h = this.lod ? this.cartaoNoPonto(x, y) : (e.target as HTMLElement).closest<HTMLElement>("[data-canvas-cartao]")?.dataset.canvasCartao ?? null;
        if (h !== this.hover) { this.hover = h; this.sujoLinhas = true; this.agendar(); }
      }
      return;
    }

    if (g.tipo === "pan") {
      this.cam = { ...this.cam, x: g.cx0 + (x - g.x0), y: g.cy0 + (y - g.y0) };
      const t = performance.now();
      g.amostras.push({ t, x, y });
      while (g.amostras.length > 2 && t - g.amostras[0].t > 90) g.amostras.shift();
      this.mudouCamera();
    } else if (g.tipo === "cartoes") {
      const dx = (x - g.x0) / this.cam.z, dy = (y - g.y0) / this.cam.z;
      if (!g.moveu && Math.hypot(x - g.x0, y - g.y0) < (g.toque ? 8 : 4)) return;
      if (g.fixo) {
        // Cartão só se move pela alça (⋮⋮): arrastar o corpo move a tela.
        window.clearTimeout(this.toqueLongo);
        this.arrasto = { tipo: "pan", id: g.id, x0: g.x0, y0: g.y0, cx0: this.cam.x, cy0: this.cam.y, amostras: [{ t: performance.now(), x, y }] };
        this.raiz.setAttribute("data-panorama", "");
        this.cam = { ...this.cam, x: this.cam.x + (x - g.x0), y: this.cam.y + (y - g.y0) };
        this.mudouCamera();
        return;
      }
      if (!g.moveu) { g.moveu = true; window.clearTimeout(this.toqueLongo); this.raiz.setAttribute("data-arrastando", ""); this.rotasValidas = false; }
      const passo = this.cfg.imaGrade ? this.cfg.gradeEspaco : 0;
      const ancora = g.origens.get(g.alvo) ?? [...g.origens.values()][0] ?? [...g.molduras.values()][0];
      // Ímã: encaixa o cartão-guia na grade e leva os outros com o mesmo deslocamento.
      let ddx = dx, ddy = dy;
      if (passo && ancora) {
        ddx = Math.round((ancora.x + dx) / passo) * passo - ancora.x;
        ddy = Math.round((ancora.y + dy) / passo) * passo - ancora.y;
      }
      for (const [id, o] of g.origens) {
        const np = { x: o.x + ddx, y: o.y + ddy };
        this.pos.set(id, np);
        const t = this.tam.get(id)!;
        this.indice.definir(id, { ...np, w: t.w, h: t.h });
        const el = this.cartoes.get(id);
        if (el) this.escreverCartao(id, el);
      }
      for (const [chave, o] of g.molduras) {
        const gr = this.grupos.find((q) => q.chave === chave);
        if (!gr) continue;
        gr.ret = { ...gr.ret, x: o.x + ddx, y: o.y + ddy };
        const el = this.molduras.get(chave);
        if (el) this.escreverMoldura(el, gr.ret);
      }
      this.sujoLinhas = this.sujoVisiveis = true;
      this.agendar();
    } else if (g.tipo === "laco") {
      g.x1 = x; g.y1 = y;
      const a = this.paraMundo(g.x0, g.y0), b = this.paraMundo(x, y);
      const ids = this.indice.consultar({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
      this.definirSelecao(new Set([...g.base, ...ids]), true);
    } else if (g.tipo === "ligar") {
      g.x = x; g.y = y;
      const alvo = this.cartaoNoPonto(x, y) ?? this.cartaoProximo(x, y, g.origem);
      g.alvo = alvo && alvo !== g.origem ? alvo : null;
      this.raiz.toggleAttribute("data-ligando-alvo", !!g.alvo);
      this.sujoLinhas = true;
      this.agendar();
    }
  };

  private aoSoltar = (e: PointerEvent) => {
    const { x, y } = this.local(e);
    this.ponteiros.delete(e.pointerId);
    window.clearTimeout(this.toqueLongo);
    if (this.pinca) {
      if (this.ponteiros.size < 2) { this.pinca = null; this.ev.aoCamera?.(this.cam); }
      // O dedo que sobrou não vira pan nem clique.
      this.arrasto = null;
      return;
    }
    const g = this.arrasto;
    if (!g || g.id !== e.pointerId) return;
    this.arrasto = null;
    this.raiz.removeAttribute("data-panorama");
    this.raiz.removeAttribute("data-arrastando");
    this.raiz.removeAttribute("data-ligando");
    this.raiz.removeAttribute("data-ligando-alvo");

    if (g.tipo === "pan") {
      const moveu = Math.hypot(x - g.x0, y - g.y0) > 4;
      if (!moveu) {
        const a = this.ev.aoClicarAresta && !this.lod ? this.arestaNoPonto(x, y) : null;
        if (a) {
          this.definirArestaFoco(a);
          const rr = this.raiz.getBoundingClientRect();
          this.ev.aoClicarAresta!(a, x + rr.left, y + rr.top);
          return;
        }
        if (this.arestaFoco) this.definirArestaFoco(null);
        if (this.selecao.size) this.definirSelecao([], true);
        return;
      }
      const t = performance.now();
      const a = g.amostras[0];
      const dt = Math.max(1, t - a.t);
      const vx = (x - a.x) / dt, vy = (y - a.y) / dt;
      if (!movimentoReduzido() && t - g.amostras[g.amostras.length - 1].t < 60 && Math.hypot(vx, vy) > 0.15) {
        this.inercia = { vx, vy, t };
        this.agendar();
      } else this.ev.aoCamera?.(this.cam);
      return;
    }
    if (g.tipo === "cartoes") {
      if (g.moveu) {
        this.pedirRotas();
        this.ev.aoMoverFim?.(new Map(g.ids.map((id) => [id, { ...this.pos.get(id)! }])), new Map([...g.molduras.keys()].map((k) => { const gr = this.grupos.find((q) => q.chave === k)!; return [k, { x: gr.ret.x, y: gr.ret.y }]; })));
        return;
      }
      if (!g.alvo) return;
      // Clique: Ctrl/⌘ abre direto; duplo clique (ou duplo toque) abre.
      if (e.ctrlKey || e.metaKey) { this.ev.aoAbrir(g.alvo, true); return; }
      const agora = performance.now();
      const ult = this.ultimoToque;
      if (ult && ult.id === g.alvo && agora - ult.t < 340 && Math.hypot(ult.x - x, ult.y - y) < 24) {
        this.ultimoToque = null;
        this.ev.aoAbrir(g.alvo, false);
      } else {
        this.ultimoToque = { id: g.alvo, t: agora, x, y };
        if (!e.shiftKey && this.selecao.size > 1) this.definirSelecao([g.alvo], true);
      }
      return;
    }
    if (g.tipo === "laco") { this.sujoLinhas = true; this.agendar(); return; }
    if (g.tipo === "ligar") {
      const alvo = g.alvo;
      this.sujoLinhas = true;
      this.agendar();
      if (alvo) this.ev.aoConectar?.(g.origem, alvo);
    }
  };

  private aoCancelar = (e: PointerEvent) => {
    this.ponteiros.delete(e.pointerId);
    window.clearTimeout(this.toqueLongo);
    if (this.ponteiros.size < 2) this.pinca = null;
    if (this.arrasto?.id === e.pointerId) {
      const g = this.arrasto;
      this.arrasto = null;
      // Arrasto interrompido: cartões voltam para onde estavam.
      if (g.tipo === "cartoes") {
        for (const [id, o] of g.origens) { this.pos.set(id, o); const el = this.cartoes.get(id); if (el) this.escreverCartao(id, el); }
        this.reconstruirIndice(this.pos);
      }
      for (const a of ["data-panorama", "data-arrastando", "data-ligando", "data-ligando-alvo"]) this.raiz.removeAttribute(a);
      this.sujoLinhas = true;
      this.agendar();
    }
  };

  private aoSairPonteiro = (e: PointerEvent) => {
    if (e.pointerType !== "touch" && this.hover && !this.arrasto) { this.hover = null; this.sujoLinhas = true; this.agendar(); }
  };

  private aoRoda = (e: WheelEvent) => {
    if ((e.target as HTMLElement).closest("[data-canvas-ui]")) return;
    e.preventDefault();
    const { x, y } = this.local(e);
    this.inercia = null;
    const linhas = e.deltaMode === 1;
    // Roda do mouse (passos grandes, sem eixo X) e pinça do touchpad (ctrl) dão zoom; dois dedos no touchpad dão pan.
    const ehZoom = e.ctrlKey || linhas || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
    if (ehZoom) {
      const d = linhas ? e.deltaY * 33 : e.deltaY;
      const fator = Math.exp(-d * (e.ctrlKey ? 0.01 : 0.0016));
      const base = this.camAnim?.para ?? this.cam;
      const z = Math.max(Z_MIN, Math.min(Z_MAX, base.z * fator));
      const k = z / base.z;
      this.irPara({ z, x: x - (x - base.x) * k, y: y - (y - base.y) * k }, !e.ctrlKey && Math.abs(e.deltaY) >= 40);
    } else {
      this.cam = { ...this.cam, x: this.cam.x - e.deltaX, y: this.cam.y - e.deltaY };
      this.camAnim = null;
      this.mudouCamera();
    }
    window.clearTimeout(this.avisoCamera);
    this.avisoCamera = window.setTimeout(() => this.ev.aoCamera?.(this.cam), 300);
  };
  private avisoCamera = 0;

  private aoMenuContexto = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-canvas-ui]")) return;
    e.preventDefault();
    if (this.arrasto) return;
    const { x, y } = this.local(e);
    const id = this.cartaoNoPonto(x, y);
    if (id && !this.selecao.has(id)) this.definirSelecao([id], true);
    this.ev.aoMenu?.(id, e.clientX, e.clientY);
  };

  private espacoPressionado = false;

  private aoTecla = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable='true'], [data-canvas-ui]")) return;
    const passo = 80;
    switch (e.key) {
      case "f": case "F":
        this.enquadrar(true, this.selecao.size ? [...this.selecao] : undefined); break;
      case "0":
        this.zoomPor(1 / this.cam.z); break;
      case "+": case "=":
        this.zoomPor(1.25); break;
      case "-": case "_":
        this.zoomPor(0.8); break;
      case "ArrowLeft": this.irPara({ ...this.cam, x: this.cam.x + passo }); break;
      case "ArrowRight": this.irPara({ ...this.cam, x: this.cam.x - passo }); break;
      case "ArrowUp": this.irPara({ ...this.cam, y: this.cam.y + passo }); break;
      case "ArrowDown": this.irPara({ ...this.cam, y: this.cam.y - passo }); break;
      case "Escape":
        if (this.selecao.size) this.definirSelecao([], true); else return;
        break;
      case "Enter":
        if (this.selecao.size === 1) this.ev.aoAbrir([...this.selecao][0], false); else return;
        break;
      case "a": case "A":
        if (e.ctrlKey || e.metaKey) this.definirSelecao(this.nos.keys(), true); else return;
        break;
      case " ":
        this.espacoPressionado = true;
        this.raiz.setAttribute("data-espaco", "");
        window.addEventListener("keyup", this.aoSoltarEspaco);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  private aoSoltarEspaco = (e: KeyboardEvent) => {
    if (e.key !== " ") return;
    this.espacoPressionado = false;
    this.raiz.removeAttribute("data-espaco");
    window.removeEventListener("keyup", this.aoSoltarEspaco);
  };
}
