import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, Check, Cloud, Laptop, Lock, ShieldCheck, X } from "lucide-react";
import { ApiError, conexoesClaude, equipes, espacoAtualDoCofre, type ConexaoAtiva, type PedidoConexao } from "@/lib/api";
import { avisar } from "@/lib/toast";
import { Toggle } from "@/components/common/Toggle";
import { Cabecalho, Secao, Seletor } from "./campos-config";

const CAMPO = "min-h-10 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-text-primary placeholder:text-text-muted outline-none focus:border-steel-400";
const BOTAO = "flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-steel-500 px-4 text-sm font-medium text-white disabled:opacity-40";
const BOTAO_SECUNDARIO = "flex min-h-10 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-3";

const VALIDADES = [
  { valor: "1", rotulo: "1 hora" },
  { valor: "8", rotulo: "8 horas" },
  { valor: "24", rotulo: "24 horas" },
] as const;

const ORIGEM: Record<string, string> = { pc: "no computador", nuvem: "numa sessão na nuvem", outro: "em outro lugar" };
const IconeOrigem = ({ origem }: { origem: string }) => (origem === "nuvem" ? <Cloud size={17} className="shrink-0 text-steel-300" aria-hidden="true" /> : <Laptop size={17} className="shrink-0 text-steel-300" aria-hidden="true" />);

function mensagem(e: unknown, padrao: string) {
  return e instanceof ApiError && e.message ? e.message : padrao;
}

function hora(iso: string) {
  return new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function useAgora() {
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setAgora(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  return agora;
}

/** Um pedido: a pessoa digita o código que o Claude mostrou no chat. O aparelho não recebe o código. */
function CartaoPedido({ pedido, agora, aoResolver, espacos }: { pedido: PedidoConexao; agora: number; aoResolver: () => void; espacos: readonly { valor: string; rotulo: string }[] }) {
  const [codigo, setCodigo] = useState("");
  const [validade, setValidade] = useState<string>("24");
  const [cofre, setCofre] = useState(false);
  // Cada espaço (Pessoal e cada equipe) tem o seu Cofre, com senha própria. Começa no espaço que está aberto no Cofre.
  const [espacoEscolhido, setEspacoEscolhido] = useState<string | null>(null);
  const espaco = espacoEscolhido ?? (espacos.some((e) => e.valor === espacoAtualDoCofre()) ? espacoAtualDoCofre() : "pessoal");
  const nomeDoEspaco = espacos.find((e) => e.valor === espaco)?.rotulo ?? "Pessoal";
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const restam = Math.max(0, Math.round((new Date(pedido.expira_em).getTime() - agora) / 1000));
  const completo = codigo.replace(/[^a-z0-9]/gi, "").length === 7;

  async function aprovar(ev: FormEvent) {
    ev.preventDefault();
    setOcupado(true); setErro(null);
    try {
      const r = await conexoesClaude.aprovar(pedido.id, { codigo, validade_horas: Number(validade), senha_cofre: cofre && senha ? senha : undefined, espaco_cofre: espaco });
      avisar(r.cofre === "destrancado" ? "Conexão aprovada e Cofre destrancado." : "Conexão aprovada. O Claude já pode continuar.", "sucesso");
      aoResolver();
    } catch (e) {
      setErro(mensagem(e, "Não foi possível aprovar."));
    } finally { setOcupado(false); }
  }

  async function negar() {
    try { await conexoesClaude.negar(pedido.id); avisar("Pedido negado.", "sucesso"); }
    catch (e) { avisar(mensagem(e, "Não foi possível negar."), "erro"); }
    aoResolver();
  }

  return (
    <form onSubmit={aprovar} className="space-y-3 border-b border-border/60 px-4 py-4 last:border-0">
      <div className="flex items-center gap-3 text-sm">
        <IconeOrigem origem={pedido.origem} />
        <span className="min-w-0 flex-1">
          <span className="block text-text-primary">{pedido.nome} {ORIGEM[pedido.origem] ?? ""}</span>
          <span className="block text-xs text-text-muted">Pedido às {hora(pedido.criado_em)}{pedido.ip ? ` · ${pedido.ip}` : ""}</span>
        </span>
        <span className={`shrink-0 tabular-nums text-xs ${restam <= 20 ? "text-error" : "text-text-muted"}`} aria-label="Tempo restante">{Math.floor(restam / 60)}:{String(restam % 60).padStart(2, "0")}</span>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs text-text-muted">Digite o código que o Claude mostrou no chat</span>
        <input autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} inputMode="text" maxLength={9} aria-label="Código do Claude" placeholder="ABC-1234" value={codigo}
          onChange={(e) => setCodigo(e.target.value.toUpperCase())} className={`${CAMPO} text-center font-mono text-lg tracking-[0.3em]`} />
      </label>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-text-muted">Vale por</span>
        <Seletor<string> label="Validade da conexão" valor={validade} opcoes={VALIDADES} onChange={setValidade} />
      </div>
      {espacos.length > 1 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-text-muted">Cofre do Claude</span>
          <Seletor<string> label="Cofre do Claude" valor={espaco} opcoes={espacos} onChange={setEspacoEscolhido} />
        </div>
      )}
      <label className="flex items-center justify-between gap-3 text-sm text-text-primary">
        <span className="flex items-center gap-2"><Lock size={15} className="text-steel-300" aria-hidden="true" />Destrancar o Cofre também</span>
        <Toggle checked={cofre} onChange={setCofre} label="Destrancar o Cofre também" />
      </label>
      {cofre && <input type="password" autoComplete="off" aria-label="Senha do Cofre" placeholder={espacos.length > 1 ? `Senha do Cofre de ${nomeDoEspaco}` : "Senha do Cofre"} value={senha} onChange={(e) => setSenha(e.target.value)} className={CAMPO} />}
      {erro && <p role="alert" className="text-sm text-error">{erro}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={ocupado || !completo || restam === 0 || (cofre && !senha)} className={BOTAO}><Check size={15} />{ocupado ? "Aprovando…" : "Aprovar"}</button>
        <button type="button" onClick={() => void negar()} className={BOTAO_SECUNDARIO}><X size={15} />Negar</button>
      </div>
    </form>
  );
}

/** Acesso do Claude: aprovar pedidos de conexão (código de 2 minutos) e ver ou revogar as conexões ativas. */
export function AcessoClaudeScreen() {
  const agora = useAgora();
  const [pedidos, setPedidos] = useState<PedidoConexao[] | null>(null);
  const [ativas, setAtivas] = useState<ConexaoAtiva[] | null>(null);
  const [espacos, setEspacos] = useState<{ valor: string; rotulo: string }[]>([{ valor: "pessoal", rotulo: "Pessoal" }]);

  useEffect(() => {
    let vivo = true;
    equipes.listarMinhas().then((lista) => { if (vivo) setEspacos([{ valor: "pessoal", rotulo: "Pessoal" }, ...lista.map((e) => ({ valor: `equipe:${e.id}`, rotulo: e.nome }))]); }).catch(() => {});
    return () => { vivo = false; };
  }, []);

  const carregar = useCallback(async () => {
    const [p, a] = await Promise.allSettled([conexoesClaude.pendentes(), conexoesClaude.ativas()]);
    setPedidos(p.status === "fulfilled" ? p.value.items : []);
    setAtivas(a.status === "fulfilled" ? a.value.items : []);
  }, []);

  // Pedidos vivem 2 minutos: a tela consulta de novo a cada 3 s enquanto está aberta.
  useEffect(() => {
    void carregar();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void conexoesClaude.pendentes().then((r) => setPedidos(r.items)).catch(() => {}); }, 3000);
    return () => window.clearInterval(t);
  }, [carregar]);

  async function revogar(c: ConexaoAtiva) {
    try { await conexoesClaude.revogar(c.id); avisar("Conexão revogada.", "sucesso"); }
    catch (e) { avisar(mensagem(e, "Não foi possível revogar."), "erro"); }
    void carregar();
  }

  const vivos = (pedidos ?? []).filter((p) => new Date(p.expira_em).getTime() > agora);

  return (
    <div className="px-4 pt-[calc(env(safe-area-inset-top)+12px)] pb-nav-safe">
      <Cabecalho titulo="Acesso do Claude" />
      <p className="mb-4 text-sm text-text-muted">Quando você pede ao Claude para colocar algo no Ecos, ele mostra um código no chat. Aprove aqui digitando esse código. A conexão vale no máximo 24 horas, não exclui nem exporta nada, e o Claude nunca vê suas senhas.</p>

      <Secao titulo="Pedidos esperando aprovação">
        {pedidos === null ? <p className="px-4 py-4 text-sm text-text-muted" role="status">Carregando…</p>
          : vivos.length === 0 ? <p className="px-4 py-4 text-sm text-text-muted">Nenhum pedido agora. Peça algo ao Claude e o pedido aparece aqui (e chega uma notificação).</p>
          : vivos.map((p) => <CartaoPedido key={p.id} pedido={p} agora={agora} aoResolver={() => void carregar()} espacos={espacos} />)}
      </Secao>

      <Secao titulo="Conexões ativas">
        {ativas === null ? <p className="px-4 py-4 text-sm text-text-muted" role="status">Carregando…</p>
          : ativas.length === 0 ? <p className="px-4 py-4 text-sm text-text-muted">Nenhuma conexão ativa.</p>
          : ativas.map((c) => (
            <div key={c.id} className="flex min-h-16 flex-wrap items-center gap-3 border-b border-border/60 px-4 py-3 text-sm last:border-0">
              <IconeOrigem origem={c.origem} />
              <span className="min-w-0 flex-1">
                <span className="block text-text-primary">{c.nome} {ORIGEM[c.origem] ?? ""}</span>
                <span className="block text-xs text-text-muted">Vale até {hora(c.expira_em)} · {c.ultimo_uso_em ? `último uso ${hora(c.ultimo_uso_em)}` : "ainda não usada"}</span>
              </span>
              <button type="button" onClick={() => void revogar(c)} className={BOTAO_SECUNDARIO}><X size={15} />Revogar</button>
            </div>
          ))}
      </Secao>

      <Secao titulo="O que a conexão pode fazer">
        <div className="space-y-1.5 px-4 py-4 text-sm text-text-muted">
          <p className="flex gap-2"><ShieldCheck size={16} className="mt-0.5 shrink-0 text-steel-300" aria-hidden="true" />Notas e tarefas: criar, buscar, ler, editar, concluir e anexar arquivos. Mandar arquivos para o Inbox.</p>
          <p className="flex gap-2"><ShieldCheck size={16} className="mt-0.5 shrink-0 text-steel-300" aria-hidden="true" />Cofre (se estiver destrancado): lançar e buscar transações e enviar comprovantes.</p>
          <p className="flex gap-2"><Bot size={16} className="mt-0.5 shrink-0 text-steel-300" aria-hidden="true" />Não pode: excluir nada, exportar ou importar dados, mexer na conta, nas equipes ou nas configurações.</p>
        </div>
      </Secao>
    </div>
  );
}
