import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Network } from "lucide-react";

import { ApiError, graficoApi, type GraficoDados } from "@/lib/api";
import { useRefreshBus } from "@/lib/refresh-bus";
import { usePreferenciasGrafico } from "@/lib/preferencias-grafico";
import { vizinhancaLocal } from "./grafo-puro";
import { CanvasEcos } from "@/components/canvas/CanvasEcos";
import { canvasDoGrafico } from "@/components/canvas/dados-canvas";
import { usePreferenciasCanvas } from "@/lib/preferencias-canvas";
import { abrirNoCanvas, acoesDeConexao, nosDeLinksExternos } from "@/components/canvas/acoes-foco";


/** Grafo de exemplo da prévia nas Configurações: um item central com notas, tarefa, evento e tags, para ver cada cor e forma. */
const EXEMPLO: GraficoDados = {
  nos: [
    { id: "p-centro", tipo: "nota", titulo: "Item aberto", espaco: null, status: null },
    { id: "p-n1", tipo: "nota", titulo: "Ideias", espaco: null, status: null },
    { id: "p-n2", tipo: "nota", titulo: "Referências", espaco: null, status: null },
    { id: "p-t1", tipo: "tarefa", titulo: "Revisar texto", espaco: null, status: "pendente" },
    { id: "p-t2", tipo: "tarefa", titulo: "Enviar versão", espaco: null, status: "concluida" },
    { id: "p-e1", tipo: "evento", titulo: "Reunião", espaco: null, status: null },
    { id: "p-g1", tipo: "tag", titulo: "#projeto", espaco: null, status: null },
    { id: "p-g2", tipo: "tag", titulo: "#estudo", espaco: null, status: null },
  ],
  arestas: [
    { origem: "p-centro", destino: "p-n1", tipo: "wikilink" },
    { origem: "p-n2", destino: "p-centro", tipo: "wikilink" },
    { origem: "p-centro", destino: "p-t1", tipo: "evento_tarefa" },
    { origem: "p-e1", destino: "p-centro", tipo: "evento_nota" },
    { origem: "p-e1", destino: "p-t2", tipo: "evento_tarefa" },
    { origem: "p-centro", destino: "p-g1", tipo: "tag" },
    { origem: "p-n1", destino: "p-g1", tipo: "tag" },
    { origem: "p-n2", destino: "p-g2", tipo: "tag" },
    { origem: "p-t1", destino: "p-g2", tipo: "tag" },
  ],
};

/**
 * Mini gráfico local do modo Focus: só o item aberto e as conexões próximas. Aparência (cores, forças) segue o Gráfico;
 * ligar/desligar, profundidade, altura e tags vêm de Configurações › Gráfico › Mini gráfico.
 */
export function MiniGrafo({ itemId, semTitulo = false, previa = false, ocultarVazio = false, externos }: { itemId: string; /** Links externos do corpo (cartões "Links externos" no foco). */ externos?: { url: string; titulo: string; dominio?: string }[]; semTitulo?: boolean; previa?: boolean; /** Sem conexões (ou carregando), não mostra nada em vez do aviso. */ ocultarVazio?: boolean }) {
  const navigate = useNavigate();
  const { versao } = useRefreshBus();
  const [prefs] = usePreferenciasGrafico();
  const [dados, setDados] = useState<GraficoDados | null>(null);
  const recentes = useRef({ navigate });
  recentes.current = { navigate };

  // Só a vizinhança do item, calculada no servidor: pedir o grafo inteiro (com o tamanho de cada arquivo lido do
  // disco) levava 2–3 s a cada nota aberta e a cada salvamento. Servidor sem a rota (versão antiga): grafo inteiro.
  useEffect(() => {
    if (!prefs.miniGrafo || previa) return;
    let ativo = true;
    graficoApi.vizinhanca(itemId, prefs.miniGrafoProfundidade, prefs.miniGrafoTags)
      .catch((e) => (e instanceof ApiError && (e.status === 404 || e.status === 405 || e.code === "RESPOSTA_INESPERADA") ? graficoApi.obter() : Promise.reject(e)))
      .then((g) => { if (ativo) setDados(g); })
      .catch(() => { if (ativo) setDados({ nos: [], arestas: [] }); });
    return () => { ativo = false; };
  }, [versao, prefs.miniGrafo, prefs.miniGrafoProfundidade, prefs.miniGrafoTags, previa, itemId]);

  const local = useMemo(
    () => previa ? vizinhancaLocal(EXEMPLO.nos, EXEMPLO.arestas, "p-centro", prefs.miniGrafoProfundidade, prefs.miniGrafoTags) : (dados ? vizinhancaLocal(dados.nos, dados.arestas, itemId, prefs.miniGrafoProfundidade, prefs.miniGrafoTags) : null),
    [previa, dados, itemId, prefs.miniGrafoProfundidade, prefs.miniGrafoTags],
  );
  const temConexoes = !!local && (local.nos.length > 1 || !!externos?.length);

  // O mini gráfico agora é um Canvas em miniatura: mesma aparência da mesa (cartões, halo, linhas), sem barra.
  const [prefsCanvas, alterarCanvas] = usePreferenciasCanvas();
  const prefsMini = useMemo(() => ({ ...prefsCanvas, agrupamento: "livre" as const, densidade: "compacto" as const, semConexao: true, tipos: { nota: true, tarefa: true, evento: true, tag: true, arquivo: true, link: true } }), [prefsCanvas]);
  const mini = useMemo(() => {
    if (!local) return null;
    const base = canvasDoGrafico(local, () => undefined);
    if (previa || !externos?.length) return base;
    const ext = nosDeLinksExternos(itemId, externos);
    return { nos: [...base.nos, ...ext.nos], arestas: [...base.arestas, ...ext.arestas] };
  }, [local, externos, itemId, previa]);
  if (!prefs.miniGrafo && !previa) return null;
  if (ocultarVazio && !temConexoes) return null;

  return (
    <section aria-label="Conexões" className="space-y-2">
      {!semTitulo && <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">Conexões</h2>}
      {temConexoes ? (
        <div className="relative overflow-hidden rounded-xl border border-border" style={{ height: prefs.miniGrafoAltura }}>
          {mini && <CanvasEcos
            nos={mini.nos}
            arestas={mini.arestas}
            prefs={prefsMini}
            alterarPrefs={(m) => { const { agrupamento: _a, densidade: _d, ...resto } = m; alterarCanvas(resto); }}
            chaveCamera={`mini:${previa ? "previa" : itemId}`}
            aoAbrir={(no) => { if (!previa) abrirNoCanvas(no, recentes.current.navigate); }}
            rotulo="Mini canvas das conexões deste item"
            compacto
            centro={previa ? "p-centro" : itemId}
            acoesCartao={previa ? undefined : (no, lado) => acoesDeConexao(no, lado, mini.nos.find((n) => n.id === itemId), (n) => abrirNoCanvas(n, recentes.current.navigate))}
          />}
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border px-3 py-4 text-xs text-text-muted">
          <Network size={14} aria-hidden /> {dados ? "Sem conexões ainda. Use [[links]] e #tags para ligar este item." : "Carregando…"}
        </p>
      )}
    </section>
  );
}
