import { SkeletonItens } from "@/components/common/SkeletonTelas";
import { CaminhoDaPasta } from "@/components/common/CaminhoDaPasta";
import { useContext, useEffect, useRef, useState } from "react";
import { useIsDesktop } from "@/lib/use-viewport";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronLeft, Folder, AlertTriangle, MoreHorizontal } from "lucide-react";
import { EditarPasta } from "@/components/views/EditarPasta";
import { usePastaAtual } from "@/lib/use-pasta-atual";
import { ListaDeItens } from "@/components/views/ListaDeItens";
import { PastasGrade } from "@/components/views/PastasGrade";
import { useModoVisualizacao } from "@/components/common/ViewModeToggle";
import { listarTodasAsPaginas, tarefas as tarefasApi, pastas as pastasApi, type TarefaResumo } from "@/lib/api";
import { tarefaResumoParaView } from "@/lib/adapters";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { useAuth } from "@/lib/auth-context";
import { useRefreshBus } from "@/lib/refresh-bus";
import { SoltarArquivos } from "@/components/common/SoltarArquivos";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { useAppUI } from "@/lib/ui-context";
import { TituloJanelaContext } from "@/lib/documento-popup";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";
import { caminhoPastaNaRota } from "@/lib/pasta-contexto";

import { mensagemDeErro } from "@/lib/erros";
/** Inside a Tarefa folder — same shape as `FolderScreen` (Notas, section 3.2), reusing the Feed's own `TaskCard`. */
export function TaskFolderScreen() {
  const desktop = useIsDesktop();
  const { "*": caminho = "" } = useParams();
  const nomeExibicao = caminho.split("/").pop() ?? caminho;
  const definirTituloJanela = useContext(TituloJanelaContext);
  const navigate = useNavigate();
  const { equipes } = useMinhasEquipes();
  const { perfil } = useAuth();
  const { versao } = useRefreshBus();
  const [modo] = useModoVisualizacao("tarefas");

  const [subpastas, setSubpastas] = useState<{ caminho: string; nome: string; contagem_itens: number }[]>([]);
  const [itens, setItens] = useState<TarefaResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  // No desktop a rota é técnica; a aba deve comunicar a pasta que a pessoa
  // realmente abriu. No mobile o contexto é nulo e nada muda.
  useEffect(() => { definirTituloJanela?.(nomeExibicao); }, [definirTituloJanela, nomeExibicao]);


  const espaco = useEspacoFiltro();
  const { espacoAtivo } = useAppUI();
  const receber = useReceberArquivos();
  const pastaAtual = usePastaAtual(caminho, "tarefa", espaco);
  const [editando, setEditando] = useState(false);
  // O servidor responde depois de o painel fechar: só segue para o nome novo se a pessoa ainda estiver nesta pasta.
  const caminhoAtualRef = useRef(caminho);
  caminhoAtualRef.current = caminho;
  const caminhoOriginalNoPainel = caminho;
  useEffect(() => {
    let vivo = true;
    Promise.all([pastasApi.listar({ tipo: "tarefa", pasta_pai: caminho, espaco }), listarTodasAsPaginas((cursor) => tarefasApi.listar({ espaco, cursor, limit: 100 }), () => vivo)])
      .then(([p, t]) => {
        if (!vivo) return;
        setSubpastas(p.subpastas);
        setItens(t);
      })
      .catch((e) => {
        if (!vivo) return;
        setErro(mensagemDeErro(e, "Não foi possível carregar esta pasta."));
        setItens([]);
      });
    return () => {
      vivo = false;
    };
  }, [caminho, versao, espaco]);

  return (
    <SoltarArquivos tipo="tarefa" pasta={caminho} espaco={espaco} className={`px-4 pt-1 ${desktop ? "flex h-full min-h-0 flex-col" : "min-h-full"}`}>
      <CaminhoDaPasta modulo="tarefas" caminho={caminho} />
      <div className="mb-4 flex items-center justify-between">
        <h1 className="group flex items-center gap-2 font-display text-2xl text-text-primary">
          <button type="button" onClick={() => navigate(-1)} aria-label="Voltar para tarefas" className="-ml-1 rounded-lg p-1 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-primary"><ChevronLeft size={21} /></button>
          <Folder size={22} className="text-cyan" />
          {nomeExibicao}
          {pastaAtual && <button type="button" onClick={() => setEditando(true)} aria-label="Editar esta pasta" title="Editar esta pasta" className="ml-0.5 rounded-lg p-1 text-text-muted opacity-0 transition-opacity hover:bg-surface-2 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-60"><MoreHorizontal size={18} /></button>}
        </h1>
      </div>
      {editando && pastaAtual && <EditarPasta pasta={pastaAtual} tipo="tarefa" espaco={espaco} aoFechar={() => setEditando(false)} aoSalvar={(novo) => { if (novo !== caminhoOriginalNoPainel && caminhoAtualRef.current === caminhoOriginalNoPainel) navigate(`/tarefas/pasta/${caminhoPastaNaRota(novo)}`, { replace: true }); }} />}
      {erro && (
        <div className="mb-4 flex items-start gap-2 rounded-2xl border border-error/40 bg-error/10 p-3 text-sm text-error">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" strokeWidth={1.75} />
          {erro}
        </div>
      )}

      <div className="mb-4">
          <PastasGrade
            chave="tarefas"
            titulo="Subpastas"
            rotuloCriar="Nova subpasta"
            espaco={espaco}
            aoCriar={() => navigate(`/tarefas/pasta/nova?pai=${encodeURIComponent(caminho)}`)}
            corIcone="text-cyan"
            pastas={subpastas}
            aoSoltarArquivos={(p, lista) => void receber(lista, { tipo: "tarefa", pasta: p.caminho, espaco: espaco ?? espacoAtivo })}
            aoAbrir={(p) => navigate(`/tarefas/pasta/${caminhoPastaNaRota(p.caminho)}`)}
          />
      </div>

      <div className={desktop ? "flex min-h-0 flex-1 flex-col" : undefined}>
        {itens === null ? (
          <SkeletonItens modo={modo} tipo="tarefa" semFeedNoDesktop rotulo="Carregando…" />
        ) : (
          <ListaDeItens rolagemPropria abasEditaveis conta={perfil?.id} chave="tarefas" tipoPastas="tarefa" mostrarCriada pesquisavel placeholderBusca={`Pesquisar em ${nomeExibicao}…`} pastaBase={caminho} chaveFiltros={`tarefas:${caminho}`} modo={modo} semFeedNoDesktop itens={itens.map((t) => tarefaResumoParaView(t, equipes, perfil))} />
        )}
      </div>
    </SoltarArquivos>
  );
}
