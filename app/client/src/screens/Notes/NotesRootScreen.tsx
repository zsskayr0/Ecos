import { Unlink } from "lucide-react";
import { SkeletonItens } from "@/components/common/SkeletonTelas";
import { EstadoErro } from "@/components/common/EstadoErro";
import { useEffect, useState } from "react";
import { useIsDesktop } from "@/lib/use-viewport";
import { useNavigate } from "react-router-dom";
import { listarTodasAsPaginas, pastas, notas as notasApi, type NotaResumo } from "@/lib/api";
import { notaResumoParaView } from "@/lib/adapters";
import { ListaDeItens } from "@/components/views/ListaDeItens";
import { PastasGrade } from "@/components/views/PastasGrade";
import { useModoVisualizacao } from "@/components/common/ViewModeToggle";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { useAuth } from "@/lib/auth-context";
import { BotaoImportarNotas, SoltarArquivos } from "@/components/common/SoltarArquivos";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { useRefreshBus } from "@/lib/refresh-bus";
import { useAppUI } from "@/lib/ui-context";
import { caminhoPastaNaRota } from "@/lib/pasta-contexto";

import { mensagemDeErro } from "@/lib/erros";
/** As visualizações da raiz consultam as notas do espaço ativo, incluindo as que estão em pastas. */
export function NotesRootScreen() {
  const desktop = useIsDesktop();
  const navigate = useNavigate();
  const { equipes } = useMinhasEquipes();
  const { perfil } = useAuth();
  const { versao } = useRefreshBus();
  const { espacoAtivo, intercalarEquipes, filtroEquipeId } = useAppUI();
  const [modo] = useModoVisualizacao("notas");
  const receber = useReceberArquivos();
  const [subpastas, setSubpastas] = useState<{ caminho: string; nome: string; contagem_itens: number }[] | null>(null);
  const [notas, setNotas] = useState<NotaResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setErro(null);
    const espaco = intercalarEquipes ? (filtroEquipeId ? `equipe:${filtroEquipeId}` : undefined) : espacoAtivo;
    Promise.all([pastas.listar({ tipo: "nota", espaco }), listarTodasAsPaginas((cursor) => notasApi.listar({ espaco, todas_as_pastas: true, cursor, limit: 100 }), () => vivo)])
      .then(([p, n]) => {
        if (!vivo) return;
        setSubpastas(p.subpastas);
        setNotas(n);
      })
      .catch((e) => { if (vivo) setErro(mensagemDeErro(e, "Não foi possível carregar as pastas.")); });
    return () => { vivo = false; };
  }, [versao, tentativa, espacoAtivo, intercalarEquipes, filtroEquipeId]);

  return (
    <SoltarArquivos tipo="nota" espaco={espacoAtivo} className={desktop ? "flex h-full min-h-0 flex-col px-4 pt-1" : "min-h-full px-4 pt-1"}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="min-w-0 truncate font-display text-2xl text-text-primary">Notas</h1>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <BotaoImportarNotas />
          <button type="button" onClick={() => navigate("/notas/links-quebrados")} title="Links [[...]] sem nota de destino" aria-label="Links [[...]] sem nota de destino" className="flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-2 hover:text-text-primary max-sm:h-9 max-sm:w-9 max-sm:px-0"><Unlink size={16} className="sm:hidden" /><span className="max-sm:hidden">Links quebrados</span></button>
        </div>
      </div>

      {erro && <EstadoErro mensagem={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />}

      <PastasGrade
        chave="notas"
        corIcone="text-steel-300"
        pastas={subpastas ?? []}
        aoSoltarArquivos={(p, lista) => void receber(lista, { tipo: "nota", pasta: p.caminho, espaco: espacoAtivo })}
        aoAbrir={(p) => navigate(`/notas/pasta/${caminhoPastaNaRota(p.caminho)}`)}
        aoCriar={() => navigate("/notas/pasta/nova")}
      />

      <p className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-text-muted">Todas as notas</p>
      <div className={desktop ? "flex min-h-0 flex-1 flex-col" : undefined}>
        {notas === null ? (
          erro ? null : <SkeletonItens modo={modo} tipo="nota" rotulo="Carregando…" />
        ) : (
          <ListaDeItens rolagemPropria abasEditaveis conta={perfil?.id} chave="notas" tipoPastas="nota" mostrarCriada modo={modo} itens={notas.map((n) => notaResumoParaView(n, equipes, perfil))} />
        )}
      </div>
    </SoltarArquivos>
  );
}
