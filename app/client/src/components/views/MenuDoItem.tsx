import { useCallback, useState } from "react";
import { CircleCheck, ExternalLink, File, FolderInput, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { MenuExplorador, type ItemMenuExplorador } from "@/desktop/MenuExplorador";
import { AcaoExplorador, type AlvoExplorador, type TipoAcao } from "@/desktop/AcaoExplorador";
import type { ItemParaMover } from "@/desktop/MoverExplorador";
import { arquivos, tarefas } from "@/lib/api";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { useRefreshBus } from "@/lib/refresh-bus";
import { definirStatusOtimista } from "@/lib/status-otimista";
import { mensagemDeErro } from "@/lib/erros";
import { avisar } from "@/lib/toast";
import type { FeedItem } from "@/lib/types";
import { caminhoDoItem, pastaDoItem } from "./util";

const chaveDo = (item: FeedItem) => `${item.tipo}:${item.id}`;

/** O servidor trabalha com o caminho do arquivo na pasta; o feed só traz o id. A pasta é listada para achar o arquivo. */
async function caminhosDos(itens: FeedItem[]): Promise<{ item: FeedItem; caminho: string }[]> {
  const porPasta = new Map<string, FeedItem[]>();
  for (const item of itens) {
    const chave = `${item.espaco}\u0000${pastaDoItem(item) ?? ""}`;
    porPasta.set(chave, [...(porPasta.get(chave) ?? []), item]);
  }
  const achados: { item: FeedItem; caminho: string }[] = [];
  for (const grupo of porPasta.values()) {
    const { arquivos: lista } = await arquivos.listar({ espaco: grupo[0].espaco, pasta: pastaDoItem(grupo[0]) ?? "" });
    for (const item of grupo) {
      const arquivo = lista.find((a) => a.id === item.id && a.tipo === item.tipo);
      if (arquivo) achados.push({ item, caminho: arquivo.caminho });
    }
  }
  return achados;
}

/**
 * Menu de notas e tarefas nas Visões (botão direito e "⋯"): o mesmo do Explorador, com as mesmas janelas de renomear, mover e excluir.
 * Com vários itens marcados e o clique num deles, mover e excluir atuam sobre todos.
 */
export function useMenuDoItem(itensDaVisao: FeedItem[], selecionados: Set<string>) {
  const abrir = useAbrirDocumento();
  const { notificar } = useRefreshBus();
  const [menu, setMenu] = useState<{ x: number; y: number; item: FeedItem } | null>(null);
  const [acao, setAcao] = useState<{ acao: TipoAcao; alvo: AlvoExplorador; espaco: string } | null>(null);
  const fechar = useCallback(() => setMenu(null), []);

  const abrirEm = (item: FeedItem, x: number, y: number) => setMenu({ x, y, item });
  const alternarEm = (item: FeedItem, caixa: DOMRect) =>
    setMenu((atual) => (atual && chaveDo(atual.item) === chaveDo(item) ? null : { x: caixa.right - 208, y: caixa.bottom + 2, item }));

  async function alternarConclusao(item: FeedItem, concluir: boolean) {
    const status = concluir ? "concluida" : "pendente";
    const reverter = definirStatusOtimista([item.id], status);
    try { await tarefas.atualizarStatus(item.id, status); notificar(); }
    catch (erro) { reverter(); avisar(mensagemDeErro(erro, "Não foi possível atualizar a tarefa."), "erro"); }
  }

  async function abrirAcao(tipo: TipoAcao, item: FeedItem) {
    const lote = tipo !== "renomear" && selecionados.size > 1 && selecionados.has(chaveDo(item))
      ? itensDaVisao.filter((atual) => selecionados.has(chaveDo(atual))) : null;
    try {
      const achados = await caminhosDos(lote ?? [item]);
      if (!achados.length) { avisar("Não encontrei o arquivo deste item.", "erro"); return; }
      const detalhes: ItemParaMover[] = achados.map(({ item: i, caminho }) => ({ caminho, rotulo: i.titulo || "Sem título", tipo: i.tipo, id: i.id }));
      const alvo: AlvoExplorador = lote
        ? { caminho: achados[0].caminho, rotulo: `${achados.length} itens`, nomeEditavel: "", pasta: false, lote: achados.map((a) => a.caminho), detalhes }
        : { caminho: achados[0].caminho, rotulo: item.titulo || "Sem título", nomeEditavel: item.titulo, pasta: false, detalhes };
      setAcao({ acao: tipo, alvo, espaco: item.espaco });
    } catch (erro) {
      avisar(mensagemDeErro(erro, "Não foi possível localizar o item."), "erro");
    }
  }

  function itensDoMenu(item: FeedItem): ItemMenuExplorador[] {
    const caminho = caminhoDoItem(item);
    const emLote = selecionados.size > 1 && selecionados.has(chaveDo(item));
    if (emLote) {
      return [
        { rotulo: `Mover ${selecionados.size} itens para…`, icone: FolderInput, acao: () => void abrirAcao("mover", item) },
        { rotulo: `Excluir ${selecionados.size} itens`, icone: Trash2, perigo: true, acao: () => void abrirAcao("excluir", item) },
      ];
    }
    return [
      { rotulo: "Abrir", icone: File, acao: () => abrir(caminho) },
      { rotulo: "Abrir em aba", icone: ExternalLink, acao: () => abrir(caminho, { ctrlKey: true, metaKey: false }) },
      { rotulo: "Abrir em segundo plano", icone: ExternalLink, acao: () => abrir(caminho, { ctrlKey: false, metaKey: false, button: 1 }) },
      ...(item.tipo === "tarefa" ? [item.status === "concluida"
        ? { rotulo: "Reabrir tarefa", icone: RotateCcw, acao: () => void alternarConclusao(item, false) }
        : { rotulo: "Concluir tarefa", icone: CircleCheck, acao: () => void alternarConclusao(item, true) }] : []),
      { rotulo: "Renomear", icone: Pencil, acao: () => void abrirAcao("renomear", item) },
      { rotulo: "Mover", icone: FolderInput, acao: () => void abrirAcao("mover", item) },
      { rotulo: "Excluir", icone: Trash2, perigo: true, acao: () => void abrirAcao("excluir", item) },
    ];
  }

  const elemento = (
    <>
      {menu && <MenuExplorador x={menu.x} y={menu.y} rotulo={menu.item.titulo || "item"} itens={itensDoMenu(menu.item)} aoFechar={fechar} />}
      {acao && <AcaoExplorador acao={acao.acao} alvo={acao.alvo} espaco={acao.espaco} aoFechar={() => setAcao(null)}
        aoConcluir={(r) => { setAcao(null); avisar(r.mensagem, "sucesso"); notificar(); }} aoRecusar={notificar} />}
    </>
  );

  return { abrirEm, alternarEm, itensDoMenu, chaveAberta: menu ? chaveDo(menu.item) : null, elemento };
}

export type MenuDoItem = Pick<ReturnType<typeof useMenuDoItem>, "abrirEm" | "alternarEm" | "chaveAberta">;
