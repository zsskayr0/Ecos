import { useCallback } from "react";
import { arquivos as apiArquivos, inbox } from "@/lib/api";
import { converterArquivo, rotaDoItem, type TipoConversao } from "@/lib/converter-arquivo";
import { abrirRota } from "@/lib/abrir-rota";
import { mensagemDeErro } from "@/lib/erros";
import { perguntarTipo } from "@/lib/pergunta-tipo";
import { useRefreshBus } from "@/lib/refresh-bus";
import { avisar } from "@/lib/toast";

const TEXTO = /\.(md|markdown|txt|docx)$/i;
export const EVENTO_INBOX = "ecos:inbox";

/** `.md` que já é um item do Ecos (cabeçalho com `id:`): entra como está, sem perguntar o que é. */
async function jaEhDoEcos(arquivo: File): Promise<boolean> {
  if (!/\.(md|markdown)$/i.test(arquivo.name)) return false;
  const cabecalho = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(await arquivo.slice(0, 4096).text());
  return !!cabecalho && /^id:/m.test(cabecalho[1]);
}

const falhasEmAviso = (falhas: string[]) => { if (falhas.length) avisar(falhas.join(" · "), "erro"); };

export async function guardarNoInbox(lista: File[]): Promise<void> {
  const falhas: string[] = [];
  for (const arquivo of lista) {
    try { await inbox.enviar(arquivo); } catch (e) { falhas.push(`${arquivo.name}: ${mensagemDeErro(e, "não foi possível guardar")}`); }
  }
  const ok = lista.length - falhas.length;
  if (ok) {
    window.dispatchEvent(new Event(EVENTO_INBOX));
    avisar(ok === 1 ? "Arquivo no Inbox" : `${ok} arquivos no Inbox`, "sucesso", { rotulo: "Abrir", aoClicar: () => abrirRota("/inbox") });
  }
  falhasEmAviso(falhas);
}

/** Onde os arquivos foram soltos. Sem `tipo` (explorador de pastas), texto pergunta se é nota ou tarefa e o resto
 * entra como arquivo; com `tipo` (telas de Notas e Tarefas), tudo vira item daquele tipo. */
export interface DestinoDeArquivos { tipo?: TipoConversao; pasta?: string; espaco: string }

export function useReceberArquivos() {
  const { notificar } = useRefreshBus();
  return useCallback(async (lista: File[], { tipo, pasta = "", espaco }: DestinoDeArquivos) => {
    let escolhido = tipo;
    const doEcos = new Set<File>();
    const perguntavel = (a: File) => TEXTO.test(a.name) && !doEcos.has(a);
    if (!tipo) {
      for (const a of lista) if (await jaEhDoEcos(a).catch(() => false)) doEcos.add(a);
      const perguntar = lista.filter(perguntavel);
      if (perguntar.length) {
        const resposta = await perguntarTipo(perguntar.map((a) => a.name), pasta);
        if (!resposta) return;
        escolhido = resposta;
      }
    }
    const falhas: string[] = [];
    let itens = 0;
    let soltos = 0;
    let ultimo = "";
    for (const arquivo of lista) {
      try {
        if (escolhido && (tipo || perguntavel(arquivo))) {
          ultimo = await converterArquivo(arquivo, escolhido, espaco, pasta || undefined);
          itens++;
        } else {
          await apiArquivos.enviar(espaco, pasta, arquivo);
          soltos++;
        }
      } catch (e) {
        falhas.push(`${arquivo.name}: ${mensagemDeErro(e, "não foi possível receber")}`);
      }
    }
    if (itens || soltos) {
      notificar();
      const nomes = escolhido === "tarefa" ? ["tarefa criada", "tarefas criadas"] : ["nota criada", "notas criadas"];
      const partes = [itens ? `${itens} ${nomes[itens === 1 ? 0 : 1]}` : "", soltos ? `${soltos} ${soltos === 1 ? "arquivo enviado" : "arquivos enviados"}` : ""].filter(Boolean);
      const destino = escolhido;
      avisar(`${partes.join(" e ")}${pasta ? ` em ${pasta}` : ""}`, "sucesso", itens === 1 && !soltos && destino ? { rotulo: "Abrir", aoClicar: () => abrirRota(rotaDoItem(destino, ultimo)) } : undefined);
    }
    falhasEmAviso(falhas);
  }, [notificar]);
}
