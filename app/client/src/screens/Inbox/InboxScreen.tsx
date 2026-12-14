import { useEffect, useRef, useState, type DragEvent } from "react";
import { FileText, Inbox, ListChecks, StickyNote, Trash2, Upload } from "lucide-react";
import { ConfirmDeleteDialog } from "@/components/common/ConfirmDeleteDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { EstadoCarregando } from "@/components/common/EstadoCarregando";
import { EstadoErro } from "@/components/common/EstadoErro";
import { inbox, type ItemInbox } from "@/lib/api";
import { converterArquivo, rotaDoItem, type TipoConversao } from "@/lib/converter-arquivo";
import { useAbrirDocumento } from "@/lib/documento-popup";
import { mensagemDeErro } from "@/lib/erros";
import { useRefreshBus } from "@/lib/refresh-bus";
import { avisar } from "@/lib/toast";
import { useAppUI } from "@/lib/ui-context";
import { useIsDesktop } from "@/lib/use-viewport";

/** Destino de um arquivo solto: fica no Inbox ou já vira o item. */
type Destino = "inbox" | TipoConversao;

const DESTINOS: { id: Destino; rotulo: string; Icone: typeof Inbox }[] = [
  { id: "inbox", rotulo: "Guardar no Inbox", Icone: Inbox },
  { id: "nota", rotulo: "Virar nota", Icone: StickyNote },
  { id: "tarefa", rotulo: "Virar tarefa", Icone: ListChecks },
];

const trazArquivos = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
const tamanho = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB`);
const rotuloTipo = (t: TipoConversao) => (t === "nota" ? "Nota criada" : "Tarefa criada");

export function InboxScreen() {
  const desktop = useIsDesktop();
  const { espacoAtivo } = useAppUI();
  const { versao, notificar } = useRefreshBus();
  const abrir = useAbrirDocumento();
  const [itens, setItens] = useState<ItemInbox[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [arrastando, setArrastando] = useState(false);
  const [apagar, setApagar] = useState<ItemInbox | null>(null);
  const [apagando, setApagando] = useState(false);
  const profundidade = useRef(0);
  const entrada = useRef<HTMLInputElement>(null);
  const recarregar = () => setRecarga((n) => n + 1);

  useEffect(() => {
    let vivo = true;
    setErro(null);
    inbox.listar()
      .then((r) => { if (vivo) setItens(r.itens); })
      .catch((e) => { if (vivo) setErro(mensagemDeErro(e, "Não foi possível abrir o Inbox.")); });
    return () => { vivo = false; };
  }, [versao, recarga]);

  // O que chega por outro aparelho (ou pelo "Compartilhar") aparece ao voltar para a janela.
  useEffect(() => {
    const aoVoltar = () => { if (document.visibilityState === "visible") recarregar(); };
    document.addEventListener("visibilitychange", aoVoltar);
    window.addEventListener("ecos:inbox", recarregar);
    return () => { document.removeEventListener("visibilitychange", aoVoltar); window.removeEventListener("ecos:inbox", recarregar); };
  }, []);

  /** Arquivos de fora (arrastados ou escolhidos), um a um; a falha de um não para os outros. */
  async function receber(arquivos: File[], destino: Destino) {
    if (!arquivos.length || ocupado) return;
    let ok = 0;
    let ultimo = "";
    const falhas: string[] = [];
    for (const arquivo of arquivos) {
      setOcupado(arquivo.name);
      try {
        if (destino === "inbox") await inbox.enviar(arquivo);
        else ultimo = await converterArquivo(arquivo, destino, espacoAtivo);
        ok++;
      } catch (e) {
        falhas.push(`${arquivo.name}: ${mensagemDeErro(e, "não foi possível receber")}`);
      }
    }
    setOcupado(null);
    if (destino === "inbox") recarregar();
    else if (ok) notificar();
    if (falhas.length) avisar(falhas.join(" · "), "erro");
    else if (destino !== "inbox") avisar(ok === 1 ? rotuloTipo(destino) : `${ok} ${destino === "nota" ? "notas criadas" : "tarefas criadas"}`, "sucesso", ok === 1 ? { rotulo: "Abrir", aoClicar: () => abrir(rotaDoItem(destino, ultimo)) } : undefined);
  }

  /** O arquivo só sai do Inbox depois que a nota ou tarefa existe. */
  async function converter(item: ItemInbox, tipo: TipoConversao) {
    if (ocupado) return;
    setOcupado(item.nome);
    try {
      const id = await converterArquivo(await inbox.baixar(item.nome), tipo, espacoAtivo);
      await inbox.excluir(item.nome);
      avisar(rotuloTipo(tipo), "sucesso", { rotulo: "Abrir", aoClicar: () => abrir(rotaDoItem(tipo, id)) });
      notificar();
    } catch (e) {
      avisar(`${item.nome}: ${mensagemDeErro(e, "não foi possível converter")}`, "erro");
    } finally {
      setOcupado(null);
      recarregar();
    }
  }

  async function confirmarApagar() {
    if (!apagar) return;
    setApagando(true);
    try {
      await inbox.excluir(apagar.nome);
      setApagar(null);
    } catch (e) {
      avisar(mensagemDeErro(e, "Não foi possível apagar."), "erro");
    } finally {
      setApagando(false);
      recarregar();
    }
  }

  const soltar = (e: DragEvent, destino: Destino) => {
    if (!trazArquivos(e)) return;
    e.preventDefault();
    e.stopPropagation();
    profundidade.current = 0;
    setArrastando(false);
    void receber(Array.from(e.dataTransfer.files), destino);
  };

  return (
    <div className={`relative px-4 pt-1 ${desktop ? "h-full min-h-0 overflow-y-auto" : "min-h-full"}`}
      onDragEnter={(e) => { if (!trazArquivos(e)) return; e.preventDefault(); profundidade.current++; setArrastando(true); }}
      onDragOver={(e) => { if (trazArquivos(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
      onDragLeave={(e) => { if (!trazArquivos(e)) return; profundidade.current = Math.max(0, profundidade.current - 1); if (!profundidade.current) setArrastando(false); }}
      onDrop={(e) => soltar(e, "inbox")}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="min-w-0 truncate font-display text-2xl text-text-primary">Inbox</h1>
        <button type="button" disabled={!!ocupado} onClick={() => entrada.current?.click()} className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-2 hover:text-text-primary disabled:opacity-50">
          <Upload size={16} />Adicionar arquivos
        </button>
        <input ref={entrada} type="file" multiple className="hidden" aria-label="Escolher arquivos para o Inbox" tabIndex={-1}
          onChange={(e) => { const arquivos = Array.from(e.target.files ?? []); e.target.value = ""; void receber(arquivos, "inbox"); }} />
      </div>

      {erro && <EstadoErro mensagem={erro} onTentarDeNovo={recarregar} />}
      {ocupado && <p role="status" className="mb-3 truncate text-sm text-text-muted">Processando {ocupado}…</p>}

      {itens === null ? (
        erro ? null : <EstadoCarregando />
      ) : itens.length === 0 ? (
        <EmptyState icon={Inbox} title="Inbox vazio" subtitle={desktop ? "Arraste arquivos para cá ou use “Adicionar arquivos”. Um .md vira nota ou tarefa num clique." : "Toque em “Adicionar arquivos” e escolha nos Downloads. Um .md vira nota ou tarefa num toque."} />
      ) : (
        <ul className="flex flex-col gap-2 pb-6">
          {itens.map((item) => (
            <li key={item.nome} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-1 px-3 py-2.5">
              <FileText size={18} className="shrink-0 text-text-muted" />
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium text-text-primary" title={item.nome}>{item.nome}</p>
                <p className="text-xs text-text-muted">{tamanho(item.bytes)} · {new Date(item.chegou_em).toLocaleDateString("pt-BR")}</p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {(["nota", "tarefa"] as const).map((tipo) => (
                  <button key={tipo} type="button" disabled={!!ocupado} onClick={() => void converter(item, tipo)} aria-label={`Virar ${tipo}: ${item.nome}`}
                    className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-2 disabled:opacity-50">
                    {tipo === "nota" ? <StickyNote size={14} /> : <ListChecks size={14} />}{tipo === "nota" ? "Nota" : "Tarefa"}
                  </button>
                ))}
                <button type="button" disabled={!!ocupado} onClick={() => setApagar(item)} aria-label={`Apagar ${item.nome}`} title="Apagar" className="rounded-lg p-2 text-text-muted hover:bg-surface-2 hover:text-error disabled:opacity-50"><Trash2 size={15} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {arrastando && <div className="absolute inset-0 z-30 flex flex-col gap-3 rounded-2xl bg-surface-1/90 p-4 backdrop-blur-sm sm:flex-row">
        {DESTINOS.map(({ id, rotulo, Icone }) => (
          <div key={id} data-testid={`soltar-${id}`} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }} onDrop={(e) => soltar(e, id)}
            className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-steel-400 text-sm font-medium text-text-primary hover:bg-surface-2">
            <Icone size={24} className="pointer-events-none" />
            <span className="pointer-events-none">{rotulo}</span>
          </div>
        ))}
      </div>}

      <ConfirmDeleteDialog open={!!apagar} title={`Apagar “${apagar?.nome ?? ""}”?`} description="O arquivo sai do Inbox de vez; não vai para a Lixeira." busy={apagando} onCancel={() => setApagar(null)} onConfirm={() => void confirmarApagar()} />
    </div>
  );
}
