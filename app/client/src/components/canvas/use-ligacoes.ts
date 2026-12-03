import { useCallback, useEffect, useMemo, useState } from "react";

import { ApiError, canvasApi, type PontaCanvas } from "@/lib/api";
import { avisarComDesfazer } from "@/lib/desfazer";
import { mensagemDeErro } from "@/lib/erros";
import { pedirIr } from "@/lib/ir-para";
import { useRefreshBus } from "@/lib/refresh-bus";
import { avisar } from "@/lib/toast";
import { chaveDaAresta } from "./motor-canvas";
import type { ArestaCanvas, NoCanvas } from "./tipos";

const ehItem = (n: NoCanvas) => n.tipo === "nota" || n.tipo === "tarefa";
const ponta = (n: NoCanvas): PontaCanvas => ({ tipo: n.tipo as PontaCanvas["tipo"], id: n.tipo === "arquivo" ? n.caminho ?? n.id : n.id });

/**
 * Ligar e desligar no Canvas, com a linha aparecendo (ou sumindo) na hora e o servidor confirmando depois.
 * Erro desfaz o otimista e avisa; sucesso avisa com "Desfazer". Quando o servidor recarrega os dados, o otimista é
 * descartado (a verdade passa a vir do índice).
 */
export function useLigacoesCanvas(arestas: ArestaCanvas[], abrir: (no: NoCanvas) => void) {
  const { notificar } = useRefreshBus();
  const [extras, setExtras] = useState<ArestaCanvas[]>([]);
  const [removidas, setRemovidas] = useState<Set<string>>(new Set());

  useEffect(() => { setExtras([]); setRemovidas(new Set()); }, [arestas]);

  const efetivas = useMemo(() => {
    if (!extras.length && !removidas.size) return arestas;
    return [...arestas.filter((a) => !removidas.has(chaveDaAresta(a))), ...extras];
  }, [arestas, extras, removidas]);

  const conectar = useCallback(async (a: NoCanvas, b: NoCanvas) => {
    if (a.tipo === "link" || b.tipo === "link") { avisar("Links externos vêm do texto da nota: edite o texto para mudá-los.", "neutro"); return; }
    if (a.tipo === "evento" || b.tipo === "evento") { avisar("Eventos se ligam a notas e tarefas pela tela do evento.", "neutro"); return; }
    if (!ehItem(a) && !ehItem(b)) { avisar("Ligue a uma nota ou tarefa: tags e arquivos não guardam links.", "neutro"); return; }
    // Quem guarda o link é a nota/tarefa de onde a linha saiu (ou a outra ponta, se a origem for tag/arquivo).
    const [escritor, outro] = ehItem(a) ? [a, b] : [b, a];
    const nova: ArestaCanvas = { origem: escritor.id, destino: outro.id, tipo: outro.tipo === "tag" ? "tag" : "wikilink" };
    if (efetivas.some((x) => x.origem === nova.origem && x.destino === nova.destino && x.tipo === nova.tipo)) {
      avisar(`“${escritor.titulo}” já está ligado a “${outro.titulo}”.`, "neutro");
      return;
    }
    setExtras((e) => [...e, nova]);
    try {
      const r = await canvasApi.conectar(ponta(escritor), ponta(outro));
      if (r.ja_existia) avisar(`Já estavam ligados.`, "neutro");
      else avisarComDesfazer(outro.tipo === "tag" ? `Tag ${outro.titulo} adicionada a “${escritor.titulo}”.` : `“${escritor.titulo}” agora menciona “${outro.titulo}”.`, () => canvasApi.desconectar(ponta(escritor), ponta(outro)), { aoDesfazer: notificar, sucesso: "Ligação desfeita." });
      notificar();
    } catch (e) {
      setExtras((x) => x.filter((y) => y !== nova));
      avisar(mensagemDeErro(e, "Não foi possível ligar os itens."), "erro");
    }
  }, [efetivas, notificar]);

  const desconectar = useCallback(async (aresta: ArestaCanvas, na: NoCanvas, nb: NoCanvas) => {
    const chave = chaveDaAresta(aresta);
    setRemovidas((r) => new Set(r).add(chave));
    const voltar = () => setRemovidas((r) => { const n = new Set(r); n.delete(chave); return n; });
    try {
      const r = await canvasApi.desconectar(ponta(na), ponta(nb));
      if (!r.removida) {
        voltar();
        avisar("Não achei essa ligação para desfazer. Ela pode ter vindo de outro lugar.", "neutro");
        return;
      }
      avisarComDesfazer("Ligação desfeita.", () => canvasApi.conectar(ponta(na), ponta(nb)), { aoDesfazer: notificar, sucesso: "Ligação refeita." });
      notificar();
    } catch (e) {
      voltar();
      const dados = e instanceof ApiError ? e.dados : undefined;
      if (dados?.motivo === "LINK_NO_TEXTO") {
        const item = dados.item as { tipo: string; id: string } | undefined;
        const dono = item?.id === na.id ? na : nb;
        const outro = dono === na ? nb : na;
        avisar("Esse link está escrito no texto. Apague-o de lá.", "neutro", {
          rotulo: "Ver onde está",
          aoClicar: () => { pedirIr(dono.id, { wikilink: outro.titulo }); abrir(dono); },
        });
        return;
      }
      avisar(mensagemDeErro(e, "Não foi possível desfazer a ligação."), "erro");
    }
  }, [notificar, abrir]);

  return { arestas: efetivas, conectar, desconectar };
}
