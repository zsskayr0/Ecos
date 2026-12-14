import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { Topbar } from "./Topbar";
import { BottomNav } from "./BottomNav";
import { Fab } from "./Fab";
import { Drawer } from "./Drawer";
import { fecharDialogoDoTopo } from "@/components/common/Dialog";
import { BuscaRapida } from "./BuscaRapida";
import { NotificacoesRapidas } from "./NotificacoesRapidas";
import { CreateFlow } from "@/screens/Create/CreateFlow";
import { useAppUI } from "@/lib/ui-context";
import { prefetchRotasProvaveis } from "@/lib/prefetch-rotas";
import { useManterPastasAbertas, usePastasTrancadas } from "@/lib/pastas-trancadas";

const ROTAS_BASE_COM_TOPBAR = ["/feed", "/timeline", "/pastas", "/notas", "/agenda", "/eventos", "/cofre", "/tarefas", "/media", "/inbox", "/arquivos", "/busca", "/lixeira"];
/** Folder-browsing sub-routes keep the topbar too (avatar/notifications
 * shouldn't disappear just because you went one level deeper) — but not
 * `/pasta/nova` (a form screen with its own back+cancel header) and not
 * single-item detail/edit screens (Nota/Tarefa/Transação detail already
 * have their own dedicated back header, by design). User feedback: "na
 * seção tarefas, a foto de perfil e as notificação não devem sumir" — the
 * bug pre-dated Tarefas, `/notas/pasta/:id` already lost it too. */
const REGEX_PASTA_COM_TOPBAR = /^\/(notas|tarefas)\/pasta\/(?!nova(?:[/?#]|$)).+$/;

function temTopbar(pathname: string): boolean {
  return ROTAS_BASE_COM_TOPBAR.includes(pathname) || REGEX_PASTA_COM_TOPBAR.test(pathname);
}

/** O cabeçalho compartilhado acompanha as telas de navegação e pastas.
 * Menus, perfis e formulários usam seus próprios cabeçalhos. */
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { capturaAberta, fecharCaptura, buscaAberta, fecharBusca, notificacoesAbertas, fecharNotificacoes, drawerAberto, fecharDrawer } = useAppUI();
  const capturaRef = useRef({ aberta: capturaAberta, fechar: fecharCaptura });
  capturaRef.current = { aberta: capturaAberta, fechar: fecharCaptura };
  // O que está por cima da tela (busca rápida, notificações, menu lateral): o voltar fecha isso antes de navegar para trás.
  const camadasRef = useRef<(() => boolean)[]>([]);
  camadasRef.current = [
    () => { if (!buscaAberta) return false; fecharBusca(); return true; },
    () => { if (!notificacoesAbertas) return false; fecharNotificacoes(); return true; },
    () => { if (!drawerAberto) return false; fecharDrawer(); return true; },
  ];
  const [avisoDeSaida, setAvisoDeSaida] = useState(false);
  const rotaAtual = useRef(location.pathname);
  const podeSairAte = useRef(0);
  const timeoutDoAviso = useRef<ReturnType<typeof setTimeout>>();
  const comTopbar = temTopbar(location.pathname);
  const documentoAberto = location.pathname.startsWith("/tarefa/") || location.pathname.startsWith("/notas/nota/");
  // Configurações: tela de passagem, sem a navegação do app (a seta de voltar fica no título).
  const emConfig = location.pathname.startsWith("/configuracoes");
  const largura = documentoAberto
    ? "max-w-6xl"
    : "lg:max-w-2xl";

  useEffect(() => { prefetchRotasProvaveis(); }, []);
  useManterPastasAbertas(usePastasTrancadas());

  useEffect(() => {
    rotaAtual.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    const mostrarAviso = () => {
      podeSairAte.current = Date.now() + 2500;
      setAvisoDeSaida(true);
      clearTimeout(timeoutDoAviso.current);
      timeoutDoAviso.current = setTimeout(() => setAvisoDeSaida(false), 2500);
    };

    let remover: { unregister: () => Promise<void> } | undefined;
    // O evento só existe no Android. No navegador e no desktop, a API pode
    // rejeitar o registro e o comportamento normal de voltar é preservado.
    void onBackButtonPress(() => {
      // Captura aberta (tela cheia por cima do app): voltar fecha ela, não navega nem sai.
      if (capturaRef.current.aberta) {
        capturaRef.current.fechar();
        return;
      }
      // Busca rápida, notificações e menu são véus sobre a tela: sem isto o voltar navegava por trás deles e eles ficavam abertos.
      if (camadasRef.current.some((fecharCamada) => fecharCamada())) return;
      // Diálogos e popups abertos (mesma pilha do Esc): fecha o do topo.
      if (fecharDialogoDoTopo()) return;
      if (rotaAtual.current !== "/feed") {
        // Voltar de verdade: um passo no histórico do app. Só sem histórico (aberto direto numa tela) cai no Feed.
        const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
        if (idx > 0) navigate(-1);
        else navigate("/feed", { replace: true });
        return;
      }

      if (Date.now() <= podeSairAte.current) {
        void invoke("encerrar_app");
        return;
      }

      mostrarAviso();
    }).then((unlisten) => { remover = unlisten; }).catch(() => undefined);

    return () => {
      void remover?.unregister();
      clearTimeout(timeoutDoAviso.current);
    };
  }, [navigate]);

  return (
    <div className={`mx-auto min-h-full bg-base ${largura}`}>
      {comTopbar && <Topbar />}
      <main className={documentoAberto || emConfig ? "pb-[var(--ecos-safe-bottom)]" : "pb-nav-safe"}>
        <Outlet />
      </main>
      {!documentoAberto && !emConfig && <BottomNav />}
      {!documentoAberto && !emConfig && <Fab />}
      <Drawer />
      <BuscaRapida />
      <NotificacoesRapidas />
      <CreateFlow />
      {avisoDeSaida && (
        <div
          aria-live="polite"
          role="status"
          className="fixed inset-x-4 bottom-[calc(var(--ecos-safe-bottom)+5.5rem)] z-[100] mx-auto w-fit rounded-xl border border-steel-500/30 bg-surface-raised px-4 py-3 text-sm font-medium text-text-primary shadow-nav"
        >
          Volte novamente para sair do app.
        </div>
      )}
    </div>
  );
}
