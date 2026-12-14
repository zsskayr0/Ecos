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
import { listarTodasAsPaginas, notas as notasApi, pastas as pastasApi, type NotaResumo } from "@/lib/api";
import { notaResumoParaView } from "@/lib/adapters";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { useAuth } from "@/lib/auth-context";
import { BotaoImportarNotas, SoltarArquivos } from "@/components/common/SoltarArquivos";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { useAppUI } from "@/lib/ui-context";
import { useRefreshBus } from "@/lib/refresh-bus";
import { TituloJanelaContext } from "@/lib/documento-popup";
import { useEspacoFiltro } from "@/lib/use-espaco-filtro";
import { caminhoPastaNaRota } from "@/lib/pasta-contexto";

import { mensagemDeErro } from "@/lib/erros";
/** Inside a folder — compact subfolders at the top, notes below with the same card as the Feed (section 3.2). */
export function FolderScreen() {
  const desktop = useIsDesktop();
  const { "*": caminho = "" } = useParams();
  const nomeExibicao = caminho.split("/").pop() ?? caminho;
  const definirTituloJanela = useContext(TituloJanelaContext);
  const navigate = useNavigate();
  const { equipes } = useMinhasEquipes();
  const { perfil } = useAuth();
  const { versao } = useRefreshBus();
  const [modo] = useModoVisualizacao("notas");

  const [subpastas, setSubpastas] = useState<{ caminho: string; nome: string; contagem_itens: number }[]>([]);
  const [notas, setNotas] = useState<NotaResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => { definirTituloJanela?.(nomeExibicao); }, [definirTituloJanela, nomeExibicao]);


  const espaco = useEspacoFiltro();
  const { espacoAtivo } = useAppUI();
  const receber = useReceberArquivos();
  const pastaAtual = usePastaAtual(caminho, "nota", espaco);
  const [editando, setEditando] = useState(false);
  // O servidor responde depois de o painel fechar: só segue para o nome novo se a pessoa ainda estiver nesta pasta.
  const caminhoAtualRef = useRef(caminho);
  caminhoAtualRef.current = caminho;
  const caminhoOriginalNoPainel = caminho;
  useEffect(() => {
    let vivo = true;
    Promise.all([pastasApi.listar({ tipo: "nota", pasta_pai: caminho, espaco }), listarTodasAsPaginas((cursor) => notasApi.listar({ espaco, todas_as_pastas: true, cursor, limit: 100 }), () => vivo)])
      .then(([p, n]) => {
        if (!vivo) return;
        setSubpastas(p.subpastas);
        setNotas(n);
      })
      .catch((e) => {
        if (!vivo) return;
        setErro(mensagemDeErro(e, "Não foi possível carregar esta pasta."));
        setNotas([]);
      });
    return () => {
      vivo = false;
    };
  }, [caminho, versao, espaco]);

  return (
    <SoltarArquivos tipo="nota" pasta={caminho} espaco={espaco} className={desktop ? "flex h-full min-h-0 flex-col px-4 pt-1" : "min-h-full px-4 pt-1"}>
      <CaminhoDaPasta modulo="notas" caminho={caminho} />
      <div className="mb-4 flex items-center justify-between">
        <h1 className="group flex items-center gap-2 font-display text-2xl text-text-primary">
          <button type="button" onClick={() => navigate(-1)} aria-label="Voltar para notas" className="-ml-1 rounded-lg p-1 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-primary"><ChevronLeft size={21} /></button>
          <Folder size={22} className="text-steel-300" />
          {nomeExibicao}
          {pastaAtual && <button type="button" onClick={() => setEditando(true)} aria-label="Editar esta pasta" title="Editar esta pasta" className="ml-0.5 rounded-lg p-1 text-text-muted opacity-0 transition-opacity hover:bg-surface-2 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-60"><MoreHorizontal size={18} /></button>}
        </h1>
        <div className="flex items-center gap-2"><BotaoImportarNotas /></div>
      </div>

      {editando && pastaAtual && <EditarPasta pasta={pastaAtual} tipo="nota" espaco={espaco} aoFechar={() => setEditando(false)} aoSalvar={(novo) => { if (novo !== caminhoOriginalNoPainel && caminhoAtualRef.current === caminhoOriginalNoPainel) navigate(`/notas/pasta/${caminhoPastaNaRota(novo)}`, { replace: true }); }} />}
      {erro && (
        <div className="mb-4 flex items-start gap-2 rounded-2xl border border-error/40 bg-error/10 p-3 text-sm text-error">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" strokeWidth={1.75} />
          {erro}
        </div>
      )}

      <div className="mb-4">
          <PastasGrade
            chave="notas"
            titulo="Subpastas"
            rotuloCriar="Nova subpasta"
            espaco={espaco}
            aoCriar={() => navigate(`/notas/pasta/nova?pai=${encodeURIComponent(caminho)}`)}
            corIcone="text-steel-300"
            pastas={subpastas}
            aoSoltarArquivos={(p, lista) => void receber(lista, { tipo: "nota", pasta: p.caminho, espaco: espaco ?? espacoAtivo })}
            aoAbrir={(p) => navigate(`/notas/pasta/${caminhoPastaNaRota(p.caminho)}`)}
          />
      </div>

      <div className={desktop ? "flex min-h-0 flex-1 flex-col" : undefined}>
        {notas === null ? (
          <SkeletonItens modo={modo} tipo="nota" rotulo="Carregando…" />
        ) : (
          <ListaDeItens rolagemPropria abasEditaveis conta={perfil?.id} chave="notas" tipoPastas="nota" mostrarCriada pastaBase={caminho} chaveFiltros={`notas:${caminho}`} modo={modo} itens={notas.map((n) => notaResumoParaView(n, equipes, perfil))} />
        )}
      </div>
    </SoltarArquivos>
  );
}
