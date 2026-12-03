import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarClock, Circle, Globe, Hash, LayoutDashboard, Paperclip, Plus, Search, StickyNote, Trash2, UsersRound, type LucideIcon } from "lucide-react";

import { CanvasEcos, type AcaoMenuCanvas } from "@/components/canvas/CanvasEcos";
import { abrirNoCanvas, acoesDeConexao, nosDeLinksExternos } from "@/components/canvas/acoes-foco";
import { tamanhoDo } from "@/components/canvas/geometria";
import { links } from "@/lib/api";
import { dominio, rotuloCurto, useTitulosExternos } from "@/lib/links-externos";
import { useGraficoCanvas } from "@/components/canvas/use-grafico-canvas";
import { usePosicoesCanvas } from "@/components/canvas/use-posicoes";
import { useLigacoesCanvas } from "@/components/canvas/use-ligacoes";
import type { NoCanvas, Ponto, TipoNoCanvas } from "@/components/canvas/tipos";
import { EmptyState } from "@/components/common/EmptyState";
import { EstadoCarregando } from "@/components/common/EstadoCarregando";
import { normalizarBusca } from "@/components/views/filtros/modelo";
import { usePreferenciasCanvas } from "@/lib/preferencias-canvas";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";

const ICONE: Record<TipoNoCanvas, LucideIcon> = { nota: StickyNote, tarefa: Circle, tag: Hash, arquivo: Paperclip, evento: CalendarClock, link: Globe };
const MAX_RESULTADOS = 8;

/**
 * Tela /canvas: uma mesa de trabalho. Começa vazia; você traz só o que interessa agora (pela busca, ou pelos vizinhos
 * de um item), arruma à mão e liga arrastando. "Focar" mostra um item com tudo o que se liga a ele (arranjo da tela
 * de Conexões), e de lá dá para pôr vizinhos na mesa. Quais itens estão na mesa = posições salvas no contexto `mesa:`.
 */
export function CanvasScreen() {
  const navigate = useNavigate();
  const espacoFiltro = useEspacoFiltro();
  const [prefs, alterar] = usePreferenciasCanvas();
  const { canvas, erro } = useGraficoCanvas(espacoFiltro);
  const { posicoes, salvar, reorganizar, tirar } = usePosicoesCanvas(`mesa:${espacoFiltro ?? "todos"}`);

  const porId = useMemo(() => new Map((canvas?.nos ?? []).map((n) => [n.id, n])), [canvas]);
  /** Itens na mesa: os que têm posição no modo livre (vale para os três modos). */
  const naMesa = useMemo(() => new Set([...(posicoes?.livre.keys() ?? [])].filter((k) => porId.has(k))), [posicoes, porId]);
  const nosMesa = useMemo(() => (canvas?.nos ?? []).filter((n) => naMesa.has(n.id)), [canvas, naMesa]);

  const abrir = useCallback((no: NoCanvas) => abrirNoCanvas(no, navigate), [navigate]);

  // ---------- Pôr e tirar da mesa
  const vizinhos = useCallback((id: string) => {
    const v = new Set<string>();
    for (const a of canvas?.arestas ?? []) { if (a.origem === id) v.add(a.destino); if (a.destino === id) v.add(a.origem); }
    v.delete(id);
    return [...v].filter((x) => porId.has(x));
  }, [canvas, porId]);

  /** Ponto livre à direita do que já está na mesa. */
  const pontoLivre = useCallback((): Ponto => {
    const livres = posicoes?.livre;
    if (!livres || !naMesa.size) return { x: 0, y: 0 };
    let maxX = -Infinity, minY = Infinity;
    for (const id of naMesa) { const p = livres.get(id)!; maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); }
    return { x: maxX + tamanhoDo({ tipo: "nota" }, prefs.densidade).w + 60, y: minY };
  }, [posicoes, naMesa, prefs.densidade]);

  const porNaMesa = useCallback((ids: string[], perto?: string) => {
    const novos = ids.filter((id) => !naMesa.has(id) && porId.has(id));
    if (!novos.length) return;
    const mudancas = new Map<string, Ponto>();
    const base = perto ? posicoes?.livre.get(perto) : undefined;
    if (base) {
      // Em volta do item de origem, num anel que cresce com a quantidade.
      const raio = 300 + novos.length * 14;
      novos.forEach((id, i) => {
        const ang = (i / novos.length) * Math.PI * 2 - Math.PI / 2;
        mudancas.set(id, { x: Math.round(base.x + Math.cos(ang) * raio), y: Math.round(base.y + Math.sin(ang) * raio * 0.7) });
      });
    } else {
      const p = pontoLivre();
      const alto = tamanhoDo({ tipo: "nota" }, prefs.densidade).h + 36;
      novos.forEach((id, i) => mudancas.set(id, { x: p.x, y: p.y + i * alto }));
    }
    salvar("livre", mudancas);
  }, [naMesa, porId, posicoes, pontoLivre, salvar, prefs.densidade]);

  // ---------- Foco (arranjo da tela de Conexões)
  const [centro, setCentro] = useState<string | null>(null);
  const noCentro = centro ? porId.get(centro) : undefined;
  const [externosBrutos, setExternosBrutos] = useState<{ url: string; texto: string | null }[]>([]);
  useEffect(() => {
    setExternosBrutos([]);
    if (!noCentro || (noCentro.tipo !== "nota" && noCentro.tipo !== "tarefa")) return;
    let ativo = true;
    links.de(noCentro.tipo, noCentro.id).then((d) => { if (ativo) setExternosBrutos(d.externos ?? []); }).catch(() => {});
    return () => { ativo = false; };
  }, [noCentro]);
  const titulosExt = useTitulosExternos(externosBrutos);
  const externosFoco = useMemo(() => (centro ? nosDeLinksExternos(centro, externosBrutos.map((e) => ({ url: e.url, titulo: titulosExt[e.url] || e.texto || rotuloCurto(e.url), dominio: dominio(e.url) }))) : null), [centro, externosBrutos, titulosExt]);
  const nosFoco = useMemo(() => {
    if (!canvas || !centro) return null;
    const viz = new Set([centro, ...vizinhos(centro)]);
    return [...canvas.nos.filter((n) => viz.has(n.id)), ...(externosFoco?.nos ?? [])];
  }, [canvas, centro, externosFoco, vizinhos]);

  const semArestas = useMemo(() => [], []);
  const ligacoes = useLigacoesCanvas(canvas?.arestas ?? semArestas, abrir);

  const acoesCartao = useCallback((no: NoCanvas, lado: Parameters<typeof acoesDeConexao>[1]): AcaoMenuCanvas[] => {
    const acoes = acoesDeConexao(no, lado, noCentro, abrir);
    if (no.tipo === "link") return acoes;
    if (!naMesa.has(no.id)) {
      acoes.push({ rotulo: "Pôr na mesa", icone: Plus, acao: () => porNaMesa([no.id], centro && naMesa.has(centro) ? centro : undefined) });
    } else if (!centro) {
      const fora = vizinhos(no.id).filter((v) => !naMesa.has(v));
      if (fora.length) acoes.push({ rotulo: `Trazer vizinhos · ${fora.length}`, icone: UsersRound, acao: () => porNaMesa(fora, no.id) });
      acoes.push({ rotulo: "Tirar da mesa", icone: Trash2, acao: () => tirar([no.id]) });
    }
    return acoes;
  }, [noCentro, abrir, naMesa, porNaMesa, centro, vizinhos, tirar]);

  // O que está na mesa foi escolhido à mão: nenhum filtro de tipo esconde.
  const prefsMesa = useMemo(() => ({ ...prefs, agrupamento: "livre" as const, semConexao: true, tipos: { nota: true, tarefa: true, tag: true, arquivo: true, evento: true, link: true } }), [prefs]);

  if (!canvas || !posicoes) return <EstadoCarregando texto="Carregando a mesa…" />;

  return (
    <div className="flex h-full min-h-[60vh] flex-col">
      <CanvasEcos
        nos={nosFoco ?? nosMesa}
        arestas={externosFoco ? [...ligacoes.arestas, ...externosFoco.arestas] : ligacoes.arestas}
        // Na mesa, o que você trouxe sempre aparece (mesmo sem ligação).
        prefs={prefsMesa}
        alterarPrefs={alterar}
        chaveCamera={`mesa:${espacoFiltro ?? "todos"}`}
        posicoes={posicoes.livre}
        aoSalvarPosicoes={salvar}
        aoReorganizar={(m) => void reorganizar(m)}
        aoAbrir={abrir}
        aoConectar={(a, b) => void ligacoes.conectar(a, b)}
        aoDesconectar={(a, na, nb) => void ligacoes.desconectar(a, na, nb)}
        centro={centro}
        aoFocar={(no) => setCentro(no.id)}
        aoSairFoco={() => setCentro(null)}
        acoesCartao={acoesCartao}
        rotulo="Mesa de trabalho"
        vazio={<EmptyState icon={LayoutDashboard} title="A mesa está vazia." subtitle={erro ?? "Busque uma nota, tarefa ou arquivo lá em cima para trazer para cá. Depois, “Trazer vizinhos” puxa o que se liga a ele."} />}
        cabecalho={
          <>
            <div className="ecos-canvas-barra ecos-canvas-barra--solta flex-col !items-start gap-0 px-3 py-2">
              <h1 className="font-display text-lg font-semibold leading-tight text-text-primary">{noCentro ? noCentro.titulo : "Mesa"}</h1>
              <p className="text-[11px] text-text-muted">{noCentro ? `${(nosFoco?.length ?? 1) - 1} ligados` : `${naMesa.size} ${naMesa.size === 1 ? "item" : "itens"} na mesa`}</p>
            </div>
            {!centro && <BuscaMesa nos={canvas.nos} naMesa={naMesa} aoEscolher={(id) => porNaMesa([id])} aoFocar={(id) => setCentro(id)} />}
            {erro && <p role="alert" className="ecos-canvas-barra ecos-canvas-barra--solta px-3 text-sm text-error">{erro}</p>}
          </>
        }
      />
    </div>
  );
}

/** Busca para trazer itens à mesa. Enter põe o primeiro; Shift+Enter foca nele. */
function BuscaMesa({ nos, naMesa, aoEscolher, aoFocar }: { nos: NoCanvas[]; naMesa: Set<string>; aoEscolher: (id: string) => void; aoFocar: (id: string) => void }) {
  const [texto, setTexto] = useState("");
  const [ativo, setAtivo] = useState(0);
  const resultados = useMemo(() => {
    const t = normalizarBusca(texto);
    if (!t) return [];
    return nos.filter((n) => n.tipo !== "link" && normalizarBusca(n.titulo).includes(t)).slice(0, MAX_RESULTADOS);
  }, [nos, texto]);
  useEffect(() => setAtivo(0), [texto]);
  const escolher = (n: NoCanvas, focar = false) => { if (focar) aoFocar(n.id); else aoEscolher(n.id); setTexto(""); };

  return (
    <div className="ecos-canvas-barra ecos-canvas-barra--solta relative !p-0" data-canvas-ui>
      <label className="flex items-center gap-2 px-3 py-1.5">
        <Search size={15} className="text-text-muted" aria-hidden />
        <input
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setAtivo((a) => Math.min(a + 1, resultados.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setAtivo((a) => Math.max(a - 1, 0)); }
            else if (e.key === "Enter" && resultados[ativo]) { e.preventDefault(); escolher(resultados[ativo], e.shiftKey); }
            else if (e.key === "Escape") setTexto("");
          }}
          placeholder="Trazer para a mesa…"
          aria-label="Buscar item para trazer para a mesa"
          className="w-56 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
        />
      </label>
      {resultados.length > 0 && (
        <ul role="listbox" className="absolute left-0 top-full z-20 mt-1.5 w-80 overflow-hidden rounded-xl border border-border bg-surface-1 p-1 shadow-lg">
          {resultados.map((n, i) => {
            const I = ICONE[n.tipo];
            const ja = naMesa.has(n.id);
            return (
              <li key={n.id} role="option" aria-selected={i === ativo}>
                <div className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${i === ativo ? "bg-surface-2" : ""}`} onMouseEnter={() => setAtivo(i)}>
                  <I size={14} className="flex-none text-text-muted" aria-hidden />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-text-primary" onClick={() => escolher(n)} disabled={ja} title={ja ? "Já está na mesa" : "Pôr na mesa"}>
                    {n.titulo}{ja && <span className="ml-1.5 text-xs text-text-muted">na mesa</span>}
                  </button>
                  <button type="button" className="flex-none rounded-md px-1.5 py-0.5 text-xs text-text-muted hover:bg-surface-3 hover:text-text-primary" onClick={() => escolher(n, true)}>Focar</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
