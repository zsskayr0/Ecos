import { avisar } from "@/lib/toast";
import { rotuloAdiamento } from "@/lib/format";
import { exportarDocumentosEmPdf } from "@/lib/exportar-pdf";
import { SkeletonTarefaDetalhe } from "@/components/common/SkeletonTelas";
import { FalhaCarga, PRAZO_CARGA_MS } from "@/components/common/FalhaCarga";
import { useAtraso } from "@/lib/use-atraso";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams } from "react-router-dom";
import { Archive, ArchiveRestore, Trash2, CheckCircle2, Circle, AlertTriangle, ListX, Check, Copy, Loader2, PanelRightClose, PanelRightOpen, FileDown, ListTree, ListChecks } from "lucide-react";
import { OpcoesNota } from "@/components/editor/OpcoesNota";
import { alternarSumarioLateral, reiniciarSumarioLateral, useSumarioLateralAberto } from "@/components/editor/sumario-lateral-estado";
import { BotaoCopiarCaminho } from "@/components/common/BotaoCopiarCaminho";
import { DetailHeader, DETAIL_ACTION } from "@/components/layout/DetailHeader";
import { VeuTitulo } from "@/components/layout/TituloNota";
import { CabecalhoCapturaContext } from "@/screens/Create/cabecalho-captura";
import { tarefas, ApiError, type EscopoSerie, type TarefaDetalhe } from "@/lib/api";
import { RecorrenciaTarefa } from "@/components/editor/RecorrenciaTarefa";
import { TaskComposer } from "@/components/editor/TaskComposer";
import { SubtarefasTela } from "@/components/editor/SubtarefasTela";
import { SubtarefasCorpoContext } from "@/components/editor/BlocoSubtarefas";
import { TaskPriority } from "@/components/common/TaskPriority";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDeleteDialog } from "@/components/common/ConfirmDeleteDialog";
import { avisarExcluido } from "@/lib/desfazer";
import { EMPTY_TASK, taskFromDetail, taskScheduledAt, taskTags, type TaskFields } from "@/lib/task-fields";
import { useRefreshBus } from "@/lib/refresh-bus";
import { definirStatusOtimista } from "@/lib/status-otimista";
import { ehFalhaTransitoria, useReenvioAutomatico } from "@/lib/salvamento-otimista";
import { useIsDesktop } from "@/lib/use-viewport";
import { AcoesFocusContext, AcoesEsquerdaFocusContext, AcoesJanelaContext, FecharDocumentoContext, ModoFocusDocumentoContext, PainelFocusControleContext, TituloJanelaContext } from "@/lib/documento-popup";

import { mensagemDeErro } from "@/lib/erros";
const chaveRascunho = (id: string) => `ecos.task-draft.v1:${id}`;
function lerRascunho(id: string): TaskFields | null { try { const draft = JSON.parse(localStorage.getItem(chaveRascunho(id)) ?? "null"); return draft && typeof draft.titulo === "string" ? draft as TaskFields : null; } catch { return null; } }
// Quando o rascunho foi escrito (relógio do aparelho), numa chave ao lado: serve para saber se a tarefa mudou no servidor depois dele.
const chaveRascunhoEm = (id: string) => `${chaveRascunho(id)}:em`;
function lerRascunhoEm(id: string): number | null { try { const ms = Date.parse(localStorage.getItem(chaveRascunhoEm(id)) ?? ""); return Number.isFinite(ms) ? ms : null; } catch { return null; } }
function guardarRascunho(id: string, value: TaskFields) { try { localStorage.setItem(chaveRascunho(id), JSON.stringify(value)); localStorage.setItem(chaveRascunhoEm(id), new Date().toISOString()); } catch { /* cache indisponível */ } }
function removerRascunho(id: string) { try { localStorage.removeItem(chaveRascunho(id)); localStorage.removeItem(chaveRascunhoEm(id)); } catch { /* cache indisponível */ } }
function iguais(a: TaskFields, b: TaskFields) { return JSON.stringify(a) === JSON.stringify(b); }
function payload(value: TaskFields) { return { titulo: value.titulo.trim(), prioridade: value.prioridade, scheduled_at: taskScheduledAt(value.data, value.horario), due_date: value.data || null, duration_min: value.duracao, corpo: value.corpo, tags: taskTags(value.tags, value.corpo), pasta: value.pasta ?? "", espaco: value.espaco, subtarefas: value.subtarefas }; }

export function TaskDetailScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { notificar } = useRefreshBus();
  const [tarefa, setTarefa] = useState<TarefaDetalhe | null>(null);
  const [value, setValue] = useState<TaskFields>(EMPTY_TASK);
  const [salvo, setSalvo] = useState<TaskFields>(EMPTY_TASK);
  const [naoEncontrada, setNaoEncontrada] = useState(false);
  const [confirmandoDelete, setConfirmandoDelete] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [atualizandoStatus, setAtualizandoStatus] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const demorou = useAtraso(!tarefa && !naoEncontrada, PRAZO_CARGA_MS + tentativa);
  const [escopo, setEscopo] = useState<EscopoSerie>("esta");
  const [enviandoArquivo, setEnviandoArquivo] = useState(false);
  const [timeEntries, setTimeEntries] = useState<{ id: string; tipo: "planejado" | "real"; inicio_em: string; duracao_min: number }[]>([]);
  const [subtarefasAbertas, setSubtarefasAbertas] = useState(false);
  const [falhaPassageira, setFalhaPassageira] = useState(false);
  const desktop = useIsDesktop();
  // Celular: título e ícones moram no cabeçalho (o TaskComposer os entrega pelos encaixes) e o título aberto expande com blur.
  const [slotTitulo, setSlotTitulo] = useState<HTMLElement | null>(null);
  const [slotAcoes, setSlotAcoes] = useState<HTMLElement | null>(null);
  const [tituloAtivo, setTituloAtivo] = useState(false);
  const cabecalho = useMemo(() => ({ slotTitulo, slotAcoes, tituloAtivo, setTituloAtivo }), [slotTitulo, slotAcoes, tituloAtivo]);
  const definirTituloJanela = useContext(TituloJanelaContext);
  const fecharDocumento = useContext(FecharDocumentoContext);
  const modoFocus = useContext(ModoFocusDocumentoContext);
  const painelFocus = useContext(PainelFocusControleContext);
  const sumarioAberto = useSumarioLateralAberto();
  // Cada nota/tarefa aberta começa com o sumário como pede a preferência (oculto por padrão).
  useEffect(() => { reiniciarSumarioLateral(); }, [id]);
  const rotuloSumario = sumarioAberto ? "Fechar sumário" : "Abrir sumário";
  const acoesFocus = useContext(AcoesFocusContext);
  const acoesJanela = useContext(AcoesJanelaContext);
  const acoesEsquerdaFocus = useContext(AcoesEsquerdaFocusContext);
  const valueRef = useRef(value);
  const salvoRef = useRef(salvo);
  const salvamentoEmCurso = useRef<Promise<void> | null>(null);
  const tarefaRef = useRef<TarefaDetalhe | null>(null);
  useEffect(() => { tarefaRef.current = tarefa; }, [tarefa]);
  useEffect(() => { valueRef.current = value; }, [value]);
  useEffect(() => { salvoRef.current = salvo; }, [salvo]);
  const carregarTempo = useCallback(() => { if (id) tarefas.timeEntries.listar(id).then(setTimeEntries).catch(() => {}); }, [id]);
  useEffect(() => { carregarTempo(); }, [carregarTempo]);

  /** Otimista: o tempo já aparece na lista; se o servidor recusar, sai de lá e o erro aparece. */
  async function adicionarTempo(tipo: "planejado" | "real") {
    if (!id) return;
    const entrada = { id: `otimista-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, tipo, inicio_em: new Date().toISOString(), duracao_min: value.duracao };
    setTimeEntries((lista) => [...lista, entrada]);
    try { await tarefas.timeEntries.criar(id, { tipo, inicio_em: entrada.inicio_em, duracao_min: entrada.duracao_min }); carregarTempo(); notificar(); }
    catch (e) { setTimeEntries((lista) => lista.filter((x) => x.id !== entrada.id)); setErro(mensagemDeErro(e, "Não foi possível registrar o tempo.")); }
  }
  useEffect(() => { definirTituloJanela?.(value.titulo.trim()); }, [definirTituloJanela, value.titulo]);

  useEffect(() => {
    let active = true;
    setTarefa(null); setNaoEncontrada(false); setErro(null); setConfirmandoDelete(false);
    if (!id) return;
    tarefas.obter(id).then((t) => {
      if (!active) return;
      const original = taskFromDetail(t);
      const rascunho = lerRascunho(id);
      // Rascunho mais velho que a última alteração no servidor (a tarefa foi editada em outro aparelho depois): entrar com ele
      // regravaria todos os campos antigos por cima, sem aviso. Vale o servidor, e o rascunho fica oferecido no aviso.
      const rascunhoEm = lerRascunhoEm(id), servidorEm = Date.parse(t.atualizado_em ?? "");
      const superado = !!rascunho && rascunhoEm !== null && Number.isFinite(servidorEm) && servidorEm > rascunhoEm && !iguais(rascunho, original);
      setTarefa(t); setSalvo(original); setValue(superado ? original : rascunho ?? original);
      if (superado && rascunho) avisar("Esta tarefa mudou em outro lugar depois do rascunho deste aparelho.", "neutro", { rotulo: "Usar meu rascunho", aoClicar: () => setValue(rascunho) });
    }).catch((e) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 404) setNaoEncontrada(true);
      else setErro(mensagemDeErro(e, "Não foi possível carregar a tarefa."));
    });
    return () => { active = false; };
  }, [id, desktop, tentativa]);

  // Cada edição vai para o cache local antes da próxima sincronização remota.
  useEffect(() => {
    if (!id || !tarefa) return;
    if (iguais(value, salvo)) removerRascunho(id);
    else guardarRascunho(id, value);
  }, [desktop, id, tarefa, value, salvo]);

  const sincronizar = useCallback(async () => {
    if (!id) return;
    if (salvamentoEmCurso.current) { await salvamentoEmCurso.current; return sincronizar(); }
    const snapshot = valueRef.current;
    // Título em branco passa: o servidor mantém o título atual e grava o resto (antes, nada era salvo até digitar um título).
    if (iguais(snapshot, salvoRef.current)) return;
    const pedido = (async () => {
      setSalvando(true); setErro(null); setFalhaPassageira(false);
      try {
        await tarefas.atualizar(id, tarefaRef.current?.serie ? { ...payload(snapshot), escopo } : payload(snapshot));
        setSalvo(snapshot); notificar();
        setTarefa((t) => t ? { ...t, atualizado_em: new Date().toISOString() } : t);
        if (iguais(valueRef.current, snapshot)) removerRascunho(id);
      } catch (e) { setErro(mensagemDeErro(e, "Não foi possível sincronizar as alterações.")); setFalhaPassageira(ehFalhaTransitoria(e)); }
      finally { setSalvando(false); }
    })();
    salvamentoEmCurso.current = pedido;
    try { await pedido; } finally { salvamentoEmCurso.current = null; }
  }, [id, notificar, escopo]);

  const sujo = tarefa ? !iguais(value, salvo) : false;
  // Falha passageira (limite de pedidos, servidor ocupado): o salvamento insiste sozinho, sem a pessoa digitar de novo.
  useReenvioAutomatico(falhaPassageira, () => { void sincronizarRef.current(); });
  // Trocar de tarefa (Modo Slide) desmonta esta tela: o que ainda não foi sincronizado segue para o servidor.
  const sincronizarRef = useRef(sincronizar);
  sincronizarRef.current = sincronizar;
  const excluidaRef = useRef(false);
  useEffect(() => () => { if (!excluidaRef.current && !iguais(valueRef.current, salvoRef.current)) void sincronizarRef.current(); }, []);

  // Sincroniza logo após uma pausa curta de edição, além da tentativa ao fechar.
  useEffect(() => {
    if (!id || !tarefa || !sujo) return;
    const timer = window.setTimeout(() => { void sincronizar(); }, 600);
    const aoSair = () => { void sincronizar(); };
    window.addEventListener("pagehide", aoSair);
    return () => { window.clearTimeout(timer); window.removeEventListener("pagehide", aoSair); };
  }, [id, tarefa, sujo, value, sincronizar]);

  // Trava de verdade (o estado sozinho não segura dois toques no mesmo quadro): sem ela, o toque duplo em Concluir
  // mandava "concluída" e logo "pendente", e a tarefa terminava pendente.
  const statusEmCurso = useRef(false);
  async function alternarStatus() {
    if (!id || !tarefa || atualizandoStatus || statusEmCurso.current) return;
    statusEmCurso.current = true; setAtualizandoStatus(true);
    const status = tarefa.status === "concluida" ? "pendente" : "concluida";
    const anterior = tarefa;
    setErro(null);
    // Otimista: a tela muda antes de qualquer espera; o texto pendente é enviado logo antes do status, em segundo plano.
    const reverter = definirStatusOtimista([id], status);
    setTarefa((t) => t ? { ...t, status, concluida_em: status === "concluida" ? new Date().toISOString() : null } : t);
    if (status === "concluida") fecharDocumento?.();
    try { await sincronizar().catch(() => undefined); await tarefas.atualizarStatus(id, status); notificar(); }
    // O aviso vai por toast: ao concluir, a janela já fechou e o erro desta tela não seria visto.
    catch (e) { reverter(); setTarefa(anterior); const msg = mensagemDeErro(e, "Não foi possível atualizar o status."); setErro(msg); avisar(msg, "erro"); }
    finally { statusEmCurso.current = false; setAtualizandoStatus(false); }
  }
  /** Arquivar = "não farei": a tarefa sai das listas operacionais sem ser apagada. Arquivada, o mesmo botão desarquiva. */
  async function alternarArquivada() {
    if (!id || !tarefa || atualizandoStatus || statusEmCurso.current) return;
    statusEmCurso.current = true; setAtualizandoStatus(true);
    const status = tarefa.status === "arquivada" ? "pendente" : "arquivada";
    const anterior = tarefa;
    setErro(null);
    const reverter = definirStatusOtimista([id], status);
    setTarefa((t) => t ? { ...t, status, concluida_em: null } : t);
    if (status === "arquivada") fecharDocumento?.();
    // O texto pendente vai antes do status (a tela já mudou, otimista): os dois regravam o mesmo arquivo e, em paralelo,
    // um desfazia o outro (a tarefa voltava a pendente ou o texto se perdia).
    try { await sincronizar().catch(() => undefined); await tarefas.atualizarStatus(id, status); notificar(); }
    catch (e) { reverter(); setTarefa(anterior); const msg = mensagemDeErro(e, "Não foi possível arquivar a tarefa."); setErro(msg); avisar(msg, "erro"); }
    finally { statusEmCurso.current = false; setAtualizandoStatus(false); }
  }
  /** A série mudou no servidor (regra, pausa, pulo...): recarrega só o que ela afeta, sem perder o que está sendo digitado. */
  async function recarregarSerie() {
    if (!id) return;
    notificar();
    try {
      const t = await tarefas.obter(id);
      setTarefa((atual) => atual ? { ...atual, serie: t.serie ?? null, status: t.status, concluida_em: t.concluida_em } : t);
    } catch (e) {
      // "Pular esta" manda a ocorrência para a Lixeira: não há mais o que mostrar aqui.
      if (e instanceof ApiError && e.status === 404) { removerRascunho(id); navigate(-1); }
    }
  }
  async function excluir() {
    if (!id) return;
    // Otimista: a tarefa fecha na hora e a exclusão segue em segundo plano; se falhar, avisa.
    const titulo = tarefa?.titulo ?? "";
    excluidaRef.current = true;
    setConfirmandoDelete(false);
    navigate(-1);
    try { await tarefas.excluir(id, tarefa?.serie ? escopo : undefined); removerRascunho(id); notificar(); avisarExcluido("tarefa", titulo, notificar); }
    catch (e) { excluidaRef.current = false; avisar(mensagemDeErro(e, "Não foi possível apagar a tarefa."), "erro"); }
  }
  function exportarPdf() {
    void exportarDocumentosEmPdf([{ tipo: "tarefa", id }]).catch((e) => avisar(mensagemDeErro(e, "Não foi possível exportar o PDF."), "erro"));
  }
  async function duplicar() {
    if (!tarefa) return;
    // A cópia sai do que está na tela: não precisa esperar o salvamento em curso.
    try {
      const criada = await tarefas.criar({ ...payload(value), titulo: `${value.titulo} (cópia)` });
      notificar();
      avisar("Tarefa duplicada.", "sucesso");
      navigate(`/tarefa/${criada.id}`);
    } catch (e) { setErro(mensagemDeErro(e, "Não foi possível duplicar a tarefa.")); }
  }

  const BTN_ICONE = "flex h-7 w-7 items-center justify-center rounded-md transition-colors disabled:opacity-40";
  /** Ações da tarefa no cabeçalho do modo Focus: pequenas, ao lado do X. */
  const estadoTexto = enviandoArquivo ? "Enviando anexo…" : salvando ? "Salvando…" : erro ? "Erro ao sincronizar" : sujo ? "Alterações pendentes" : "Salvo";
  const contagemSubtarefas = `${value.subtarefas.filter((s) => s.concluida).length}/${value.subtarefas.length}`;
  const rotuloSubtarefas = value.subtarefas.length ? `Subtarefas (${contagemSubtarefas})` : "Subtarefas";
  const acoesDoCabecalho = tarefa ? <>
    <span aria-live="polite" title={estadoTexto} className={`mr-1 max-w-40 truncate text-xs ${erro ? "text-error" : "text-text-secondary"}`}>{estadoTexto}</span>
    <button type="button" onClick={alternarStatus} disabled={atualizandoStatus || enviandoArquivo} aria-pressed={tarefa.status === "concluida"} aria-label={tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"} title={tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"} className={`${BTN_ICONE} text-success hover:bg-success/15`}>{atualizandoStatus ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" /> : <Check size={15} />}</button>
    <button type="button" onClick={() => setConfirmandoDelete(true)} aria-label="Apagar tarefa" title="Apagar tarefa" className={`${BTN_ICONE} text-error hover:bg-error/15`}><Trash2 size={15} /></button>
    <OpcoesNota menu semRodape semSlotEditor rotulo="Opções da tarefa" revisada onRevisar={() => {}} onExportarPdf={exportarPdf}
      criadoEm={tarefa.criado_em} atualizadoEm={tarefa.atualizado_em ?? tarefa.criado_em} estado={salvando ? "Salvando…" : sujo ? "Alterações pendentes" : "Salvo"} erro={!!erro}
      classeBotao={`${BTN_ICONE} text-text-muted hover:bg-surface-3 hover:text-text-primary`}
      acoes={(fechar) => <>
        <BotaoCopiarCaminho variante="linha" tipo="tarefa" espaco={value.espaco} pasta={value.pasta} titulo={value.titulo} />
        <button type="button" onClick={() => { fechar(); void duplicar(); }} className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-border px-3 text-sm text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary"><Copy size={16} />Duplicar tarefa</button>
        <button type="button" onClick={() => { fechar(); void alternarArquivada(); }} className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-border px-3 text-sm text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary">{tarefa.status === "arquivada" ? <ArchiveRestore size={16} /> : <Archive size={16} />}{tarefa.status === "arquivada" ? "Desarquivar tarefa" : "Arquivar tarefa (não farei)"}</button>
      </>} />
    <span aria-hidden className="mx-1 h-4 w-px bg-border" />
    <button type="button" onClick={() => setSubtarefasAbertas(true)} aria-label={rotuloSubtarefas} title={rotuloSubtarefas} className={`${BTN_ICONE} w-auto gap-1 px-1.5 text-text-muted hover:bg-surface-3 hover:text-text-primary`}><ListChecks size={15} />{value.subtarefas.length > 0 && <span className="font-mono-value text-[11px]">{contagemSubtarefas}</span>}</button>
    <button type="button" onClick={() => alternarSumarioLateral()} aria-pressed={sumarioAberto} aria-label={rotuloSumario} title={rotuloSumario} className={`${BTN_ICONE} text-text-muted hover:bg-surface-3 hover:text-text-primary aria-pressed:text-text-primary`}><ListTree size={15} /></button>
    {painelFocus.disponivel !== false && <button type="button" onClick={painelFocus.alternar} aria-pressed={painelFocus.aberto} aria-label={painelFocus.aberto ? "Recolher painel lateral" : "Expandir painel lateral"} title={painelFocus.aberto ? "Recolher painel lateral" : "Expandir painel lateral"} className={`${BTN_ICONE} text-text-muted hover:bg-surface-3 hover:text-text-primary`}>{painelFocus.aberto ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}</button>}
    <span aria-hidden className="mx-1 h-4 w-px bg-border" />
  </> : null;

  const ctxSubtarefas = { subtarefas: value.subtarefas, onChange: (subtarefas: TaskFields["subtarefas"]) => setValue((anterior) => ({ ...anterior, subtarefas })), onAbrirTodas: () => setSubtarefasAbertas(true) };
  const recorrencia = tarefa ? <RecorrenciaTarefa tarefaId={tarefa.id} serie={tarefa.serie ?? null} temData={!!value.data} concluida={tarefa.status === "concluida"} escopo={escopo} onEscopo={setEscopo} onMudou={() => void recarregarSerie()} /> : null;
  const conteudo = <div className="ecos-detail-content">
    {erro && <div role="alert" className="mb-5 flex items-start gap-2 rounded-xl border border-error/40 bg-error/10 p-3 text-sm text-error"><AlertTriangle size={17} className="mt-0.5 shrink-0" />{erro}</div>}
    {naoEncontrada ? <EmptyState icon={ListX} title="Essa tarefa sumiu." subtitle="Pode ter sido movida ou apagada." /> : !tarefa ? (erro || demorou ? <FalhaCarga motivo={erro} ressalva="A tarefa não foi apagada." aoTentar={() => setTentativa((n) => n + 1)} /> : <SkeletonTarefaDetalhe desktop={desktop} rotulo="Carregando…" />) : <>
      <ConfirmDeleteDialog open={confirmandoDelete} title="Apagar esta tarefa?" busy={salvando} onCancel={() => setConfirmandoDelete(false)} onConfirm={excluir}
        description={!tarefa.serie ? undefined : escopo === "esta" ? "Só esta ocorrência vai para a Lixeira; a série continua com a próxima. Para encerrar a série, mude \"Ao editar, aplicar a\" em Repetir." : escopo === "proximas" ? "Esta ocorrência vai para a Lixeira e a série é encerrada: nenhuma próxima será criada." : "Esta e as outras ocorrências pendentes vão para a Lixeira e a série é encerrada. As já concluídas ficam."} />
      {subtarefasAbertas && <SubtarefasTela titulo={value.titulo} subtarefas={value.subtarefas} onChange={(subtarefas) => setValue((anterior) => ({ ...anterior, subtarefas }))} corpo={value.corpo} onCorpoChange={(corpo) => setValue((anterior) => ({ ...anterior, corpo }))} onFechar={() => setSubtarefasAbertas(false)} />}
      <TaskComposer key={id} itemId={id} editing createdAt={tarefa.criado_em} editedAt={tarefa.atualizado_em ?? tarefa.criado_em} completedAt={tarefa.status === "concluida" ? tarefa.concluida_em : null} postponed={rotuloAdiamento(tarefa.adiada_de, tarefa.adiamentos)} dirty={sujo} value={value} onChange={(patch) => setValue((previous) => ({ ...previous, ...patch }))} onSave={sincronizar} saving={salvando && !confirmandoDelete} floatingSave={false} showPriority={!desktop} focusMode={modoFocus}
        menuCelular={!desktop ? {
          passos: { arquivada: tarefa.status === "arquivada", onArquivar: () => void alternarArquivada(), onExcluir: () => setConfirmandoDelete(true), desabilitado: atualizandoStatus || enviandoArquivo },
          estado: estadoTexto, erro: !!erro, onExportarPdf: exportarPdf,
          detalhesExtra: recorrencia,
          acoes: (fechar) => <>
            <BotaoCopiarCaminho variante="linha" tipo="tarefa" espaco={value.espaco} pasta={value.pasta} titulo={value.titulo} />
            <button type="button" onClick={() => { fechar(); void duplicar(); }} className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-border px-3 text-sm text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary"><Copy size={16} />Duplicar tarefa</button>
          </>,
          extra: <button type="button" onClick={alternarStatus} disabled={atualizandoStatus} aria-label={tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"} aria-pressed={tarefa.status === "concluida"} className={`${DETAIL_ACTION} text-text-secondary disabled:opacity-40`}>{tarefa.status === "concluida" ? <CheckCircle2 size={20} className="text-success" /> : <Circle size={20} />}</button>,
        } : undefined} onUploadingChange={setEnviandoArquivo} timePanel={<><div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-text-secondary">Tempo realizado <span className="font-mono-value text-text-primary">{timeEntries.filter((e) => e.tipo === "real").reduce((n, e) => n + e.duracao_min, 0)} min</span></p><button type="button" onClick={() => adicionarTempo("real")} className="min-h-9 rounded-lg border border-success px-3 text-sm text-success disabled:opacity-40">Registrar tempo</button></div>{timeEntries.length > 0 && <div className="overflow-hidden rounded-lg border border-border">{timeEntries.map((entry) => <div key={entry.id} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 text-sm last:border-0"><span className="text-text-secondary">{new Date(entry.inicio_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span><span className={entry.tipo === "planejado" ? "text-steel-300" : "text-success"}>{entry.tipo === "planejado" ? "Planejado" : "Real"} · {entry.duracao_min} min</span></div>)}</div>}</>} titleActions={desktop && (modoFocus && acoesFocus ? createPortal(acoesDoCabecalho, acoesFocus) : <div className="flex shrink-0 items-center gap-2">
        {!modoFocus && <TaskPriority compact value={value.prioridade} onChange={(prioridade) => setValue((anterior) => ({ ...anterior, prioridade }))} />}
        {!modoFocus && !acoesJanela && <BotaoCopiarCaminho variante="icone" tipo="tarefa" espaco={value.espaco} pasta={value.pasta} titulo={value.titulo} />}
        {!modoFocus && <button type="button" onClick={() => alternarSumarioLateral()} aria-pressed={sumarioAberto} aria-label={rotuloSumario} title={rotuloSumario} className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-border text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary aria-pressed:bg-surface-2"><ListTree size={17} /></button>}
        {!modoFocus && <button type="button" onClick={exportarPdf} aria-label="Exportar PDF" title="Exportar PDF" className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-border text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary"><FileDown size={17} /></button>}
        {!modoFocus && <button type="button" onClick={() => void duplicar()} aria-label="Duplicar tarefa" title="Duplicar tarefa" className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-border text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary disabled:opacity-40"><Copy size={17} /></button>}
        {modoFocus ? <button type="button" onClick={alternarStatus} disabled={atualizandoStatus || enviandoArquivo} aria-pressed={tarefa.status === "concluida"} aria-label={tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"} title={tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"} className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-success text-sm font-semibold text-success transition-colors hover:bg-success hover:text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-success disabled:opacity-40">{atualizandoStatus ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" /> : <Check size={16} />}</button> : <button type="button" onClick={alternarStatus} disabled={atualizandoStatus || enviandoArquivo} aria-pressed={tarefa.status === "concluida"} className="flex min-h-[52px] items-center justify-center gap-2 rounded-xl border border-success px-4 text-sm font-semibold text-success transition-colors hover:bg-success hover:text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-success disabled:opacity-40">{atualizandoStatus ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" /> : <Check size={16} />}{tarefa.status === "concluida" ? "Reabrir tarefa" : "Concluir tarefa"}</button>}
        <button type="button" onClick={alternarArquivada} disabled={atualizandoStatus || enviandoArquivo} aria-pressed={tarefa.status === "arquivada"} aria-label={tarefa.status === "arquivada" ? "Desarquivar tarefa" : "Arquivar tarefa (não farei)"} title={tarefa.status === "arquivada" ? "Desarquivar tarefa" : "Arquivar tarefa (não farei)"} className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-border text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary disabled:opacity-40">{tarefa.status === "arquivada" ? <ArchiveRestore size={17} /> : <Archive size={17} />}</button>
        <button type="button" onClick={() => setConfirmandoDelete(true)} aria-label="Apagar tarefa" title="Apagar tarefa" className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-error text-error transition-colors hover:bg-error hover:text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-error disabled:opacity-40"><Trash2 size={18} /></button>
        {modoFocus && painelFocus.disponivel !== false && <button type="button" onClick={painelFocus.alternar} aria-pressed={painelFocus.aberto} aria-label={painelFocus.aberto ? "Recolher painel lateral" : "Expandir painel lateral"} title={painelFocus.aberto ? "Recolher painel lateral" : "Expandir painel lateral"} className="flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl border border-border text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary">{painelFocus.aberto ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}</button>}
      </div>)} painelExtra={desktop && modoFocus ? <section aria-label="Prioridade" className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">Prioridade</h2>
        <TaskPriority comRotulos value={value.prioridade} onChange={(prioridade) => setValue((anterior) => ({ ...anterior, prioridade }))} />
      </section> : undefined} />
      {desktop && recorrencia}
    </>}
  </div>;

  // Sem cabeçalho no desktop: a barra do editor gruda rente ao topo, sem fresta por onde o texto rolando aparece.
  if (desktop) return <div className="ecos-detail-page min-w-0" style={{ "--ecos-editor-sticky-top": "0px" } as React.CSSProperties}>{modoFocus && acoesEsquerdaFocus && createPortal(<span title={value.pasta ? `Pasta: ${value.pasta}` : "Sem pasta"} className="max-w-[28rem] truncate text-xs text-text-muted">{value.pasta ? value.pasta.split("/").filter(Boolean).join(" › ") : "Sem pasta"}</span>, acoesEsquerdaFocus)}{!modoFocus && acoesJanela && createPortal(<BotaoCopiarCaminho variante="pequeno" tipo="tarefa" espaco={value.espaco} pasta={value.pasta} titulo={value.titulo} />, acoesJanela)}<SubtarefasCorpoContext.Provider value={ctxSubtarefas}>{conteudo}</SubtarefasCorpoContext.Provider></div>;

  return <CabecalhoCapturaContext.Provider value={tarefa ? cabecalho : null}><div className="ecos-detail-page min-w-0">
    <DetailHeader onBack={() => navigate(-1)} recolher={tituloAtivo}
      titulo={<div ref={setSlotTitulo} className="min-w-0 pt-1" />}
      actions={<div ref={setSlotAcoes} className="flex items-center gap-1" />} />
    <VeuTitulo ativo={tituloAtivo} />
    <SubtarefasCorpoContext.Provider value={ctxSubtarefas}>{conteudo}</SubtarefasCorpoContext.Provider>
  </div></CabecalhoCapturaContext.Provider>;
}
