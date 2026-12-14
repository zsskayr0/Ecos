import { SkeletonItens } from "@/components/common/SkeletonTelas";
import { EstadoErro } from "@/components/common/EstadoErro";
import { useEffect, useState } from "react";
import { useIsDesktop } from "@/lib/use-viewport";
import { useNavigate } from "react-router-dom";
import { listarTodasAsPaginas, pastas, tarefas as tarefasApi, type TarefaResumo } from "@/lib/api";
import { tarefaResumoParaView } from "@/lib/adapters";
import { ListaDeItens } from "@/components/views/ListaDeItens";
import { PastasGrade } from "@/components/views/PastasGrade";
import { useModoVisualizacao } from "@/components/common/ViewModeToggle";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { useAuth } from "@/lib/auth-context";
import { useRefreshBus } from "@/lib/refresh-bus";
import { SoltarArquivos } from "@/components/common/SoltarArquivos";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { useAppUI } from "@/lib/ui-context";
import { caminhoPastaNaRota } from "@/lib/pasta-contexto";

import { mensagemDeErro } from "@/lib/erros";
/**
 * Tarefas — root-level folder grid, same shape as `NotesRootScreen` (section
 * 3.2) but for the `Tarefas/` tree. Reachable from the Drawer (section 3.9)
 * since Tarefas already has a slot in the bottom nav for the Agenda
 * time-blocking view (section 2.1) — this is the folder-browsing mode,
 * not a second nav icon. The list below is deliberately unfiltered by
 * folder: its folder chip must be able to show the contents of any folder.
 */
export function TaskFoldersRootScreen() {
  const desktop = useIsDesktop();
  const navigate = useNavigate();
  const { equipes } = useMinhasEquipes();
  const { perfil } = useAuth();
  const { versao } = useRefreshBus();
  const { espacoAtivo, intercalarEquipes, filtroEquipeId } = useAppUI();
  const [modo] = useModoVisualizacao("tarefas");
  const receber = useReceberArquivos();
  const [subpastas, setSubpastas] = useState<{ caminho: string; nome: string; contagem_itens: number }[] | null>(null);
  const [tarefas, setTarefas] = useState<TarefaResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setErro(null);
    // Não passe `pasta` aqui. A barra de filtros opera localmente sobre esta
    // lista; buscar só `pasta: ""` fazia qualquer pasta escolhida resultar
    // em zero itens, mesmo que ela tivesse tarefas.
    const espaco = intercalarEquipes ? (filtroEquipeId ? `equipe:${filtroEquipeId}` : undefined) : espacoAtivo;
    Promise.all([pastas.listar({ tipo: "tarefa", espaco }), listarTodasAsPaginas((cursor) => tarefasApi.listar({ espaco, cursor, limit: 100 }), () => vivo)])
      .then(([p, t]) => {
        if (!vivo) return;
        setSubpastas(p.subpastas);
        setTarefas(t);
      })
      .catch((e) => { if (vivo) setErro(mensagemDeErro(e, "Não foi possível carregar as pastas.")); });
    return () => { vivo = false; };
  }, [versao, tentativa, espacoAtivo, intercalarEquipes, filtroEquipeId]);

  return (
    <SoltarArquivos tipo="tarefa" espaco={espacoAtivo} className={`px-4 pt-1 ${desktop ? "flex h-full min-h-0 flex-col" : "min-h-full"}`}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="min-w-0 truncate font-display text-2xl text-text-primary">Tarefas</h1>
      </div>

      {erro && <EstadoErro mensagem={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />}

      <PastasGrade
        chave="tarefas"
        corIcone="text-cyan"
        pastas={subpastas ?? []}
        aoSoltarArquivos={(p, lista) => void receber(lista, { tipo: "tarefa", pasta: p.caminho, espaco: espacoAtivo })}
        aoAbrir={(p) => navigate(`/tarefas/pasta/${caminhoPastaNaRota(p.caminho)}`)}
        aoCriar={() => navigate("/tarefas/pasta/nova")}
      />

      <p className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-text-muted">Todas as tarefas</p>
      <div className={desktop ? "flex min-h-0 flex-1 flex-col" : undefined}>
        {tarefas === null ? (
          erro ? null : <SkeletonItens modo={modo} tipo="tarefa" semFeedNoDesktop rotulo="Carregando…" />
        ) : (
          <ListaDeItens rolagemPropria abasEditaveis conta={perfil?.id} chave="tarefas" tipoPastas="tarefa" mostrarCriada pesquisavel placeholderBusca="Pesquisar em todas as tarefas…" modo={modo} semFeedNoDesktop itens={tarefas.map((t) => tarefaResumoParaView(t, equipes, perfil))} />
        )}
      </div>
    </SoltarArquivos>
  );
}
