import type { Retangulo } from "./tipos";

/**
 * Hash espacial em grade uniforme: responde "quem está nesta área" sem varrer todos os cartões.
 * Com 5 mil cartões e a tela mostrando ~100, a consulta toca só as células visíveis.
 */
export class IndiceEspacial {
  private celulas = new Map<string, Set<string>>();
  private rets = new Map<string, Retangulo>();

  constructor(private readonly celula = 512) {}

  private chaves(r: Retangulo): string[] {
    const c = this.celula;
    const x0 = Math.floor(r.x / c), x1 = Math.floor((r.x + r.w) / c);
    const y0 = Math.floor(r.y / c), y1 = Math.floor((r.y + r.h) / c);
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x},${y}`);
    return out;
  }

  get tamanho() { return this.rets.size; }

  limpar() { this.celulas.clear(); this.rets.clear(); }

  definir(id: string, r: Retangulo) {
    if (this.rets.has(id)) this.remover(id);
    this.rets.set(id, r);
    for (const k of this.chaves(r)) {
      let s = this.celulas.get(k);
      if (!s) this.celulas.set(k, (s = new Set()));
      s.add(id);
    }
  }

  remover(id: string) {
    const r = this.rets.get(id);
    if (!r) return;
    for (const k of this.chaves(r)) {
      const s = this.celulas.get(k);
      s?.delete(id);
      if (s && !s.size) this.celulas.delete(k);
    }
    this.rets.delete(id);
  }

  /** Ids cujo retângulo cruza `r` (teste exato, não só a célula). */
  consultar(r: Retangulo): string[] {
    const vistos = new Set<string>();
    const out: string[] = [];
    for (const k of this.chaves(r)) {
      const s = this.celulas.get(k);
      if (!s) continue;
      for (const id of s) {
        if (vistos.has(id)) continue;
        vistos.add(id);
        const q = this.rets.get(id)!;
        if (q.x < r.x + r.w && q.x + q.w > r.x && q.y < r.y + r.h && q.y + q.h > r.y) out.push(id);
      }
    }
    return out;
  }

  /** Cartão sob o ponto; quando há sobreposição, o último definido (desenhado por cima) ganha. */
  noPonto(x: number, y: number): string | null {
    const ids = this.consultar({ x, y, w: 0.001, h: 0.001 });
    return ids.length ? ids[ids.length - 1] : null;
  }
}
