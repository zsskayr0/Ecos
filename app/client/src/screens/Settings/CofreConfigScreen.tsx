import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ExternalLink, Github, Lock } from "lucide-react";
import { ABAS_COFRE, type Aba } from "./abas-cofre";
import { vault } from "@/lib/api";
import { useAppUI } from "@/lib/ui-context";
import { useAuth } from "@/lib/auth-context";
import { useMinhasEquipes } from "@/lib/use-minhas-equipes";
import { useRefreshBus } from "@/lib/refresh-bus";
import { chaveDoCofre, lembrarSenha, lembrarSenhaSuportado, limparBloqueioManual } from "@/lib/cofre-lembrado";
import { VaultLockScreen } from "@/screens/Vault/VaultLockScreen";
import { SenhaLembrada } from "@/screens/Vault/SenhaLembrada";
import { VaultCsv } from "@/screens/Vault/VaultCsv";
import { BackupsCofre } from "@/screens/Vault/BackupsCofre";
import { PeriodPicker } from "@/screens/Vault/nexus/PeriodPicker";
import { defaultPeriod, periodRange, type Period } from "@/screens/Vault/nexus/period";
import { TELAS_VALORES, salvarCategoriaTema, salvarModoValor, salvarMoeda, usePreferenciasCofre, type ModoValor, type TemaCategoria } from "@/lib/exibicao-valores";
import { MOEDAS } from "@/lib/format";
import { Bandeira } from "@/components/common/globo/Bandeira";
import { CURVAS } from "@/components/brand/LogoAnimada";
import { SeletorEcos } from "@/components/common/SeletorEcos";
import { IndicadorValor } from "@/screens/Vault/nexus/IndicadorValor";
import { OPCOES_AUTO_BLOQUEIO, lerAutoBloqueioMin, salvarAutoBloqueioMin } from "@/lib/auto-bloqueio";

const MODOS_VALOR: { id: ModoValor; rotulo: string }[] = [{ id: "numero", rotulo: "Número" }, { id: "barra", rotulo: "Barra" }, { id: "anel", rotulo: "Anel" }];

/** Escolha por tela de como o valor aparece: só o número, com barra ou com anel. Fica neste dispositivo; não depende do Cofre estar aberto. */
function ExibicaoValores() {
  const prefs = usePreferenciasCofre();
  const atual = prefs.modos;
  return (
    <div className="mt-5 flex flex-col gap-2.5">
      <p className="text-sm text-text-muted">Estas opções valem para o Cofre desta equipe; cada equipe tem as suas.</p>
      <Linha titulo="Moeda" descricao="Só o símbolo muda: os valores guardados não são convertidos.">
        <SeletorEcos valor={prefs.moeda} ariaLabel="Moeda" classe="cofre-config-btn !w-[200px] !justify-between" alinhar="dir" larguraMin={200} onChange={salvarMoeda} opcoes={MOEDAS.map((m) => ({ valor: m.id, rotulo: m.rotulo, visual: <Bandeira pais={m.pais} className="h-3.5 w-5 rounded-[2px]" /> }))} />
      </Linha>
      {(["claro", "escuro"] as TemaCategoria[]).map((tema) => (
        <Linha key={tema} titulo={`Categoria na lista · tema ${tema}`} descricao="Nome e cor da categoria ao lado do ícone, na lista de lançamentos.">
          <div className="flex gap-1.5">
            <button type="button" role="switch" aria-checked={prefs.categoria[tema].nome} aria-label="Nome da categoria" className="cofre-slide-nome" data-visivel={prefs.categoria[tema].nome}
              onClick={() => salvarCategoriaTema(tema, { nome: !prefs.categoria[tema].nome })}>
              <span className="cofre-slide-nome-icone" aria-hidden><svg viewBox="0 0 680 640" width="13" height="12">{CURVAS.map((d, i) => <path key={i} d={d} fill="#fff" fillRule="evenodd" />)}</svg></span>
              <span className="cofre-slide-nome-texto" data-q="visivel">Nome visível</span>
              <span className="cofre-slide-nome-texto" data-q="oculto">Nome oculto</span>
            </button>
            <button type="button" role="switch" aria-checked={prefs.categoria[tema].cor} aria-label="Cor da categoria" className="cofre-slide-nome cofre-slide-cor" data-visivel={prefs.categoria[tema].cor}
              onClick={() => salvarCategoriaTema(tema, { cor: !prefs.categoria[tema].cor })}>
              <span className="cofre-slide-cor-amostra" aria-hidden />
              <span className="cofre-slide-nome-texto" data-q="visivel">Com cor</span>
              <span className="cofre-slide-nome-texto" data-q="oculto">Sem cor</span>
            </button>
          </div>
        </Linha>
      ))}
      <p className="text-sm text-text-muted">Barra e anel mostram o valor em relação ao maior valor da tela no período selecionado.</p>
      {TELAS_VALORES.map((t) => (
        <Linha key={t.id} titulo={t.rotulo}>
          <div role="radiogroup" aria-label={`Exibição de valores em ${t.rotulo}`} className="flex gap-1.5">
            {MODOS_VALOR.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={atual[t.id] === m.id} className="cofre-config-btn" data-ativa={atual[t.id] === m.id || undefined}
                style={atual[t.id] === m.id ? { outline: "2px solid var(--cofre-accent, #3b82f6)" } : undefined} onClick={() => salvarModoValor(t.id, m.id)}>
                {m.id === "numero" ? "42" : <IndicadorValor modo={m.id} valor={60} max={100} />}{m.rotulo}
              </button>
            ))}
          </div>
        </Linha>
      ))}
    </div>
  );
}

export type { Aba } from "./abas-cofre";
export { ABAS_COFRE } from "./abas-cofre";

const OPCOES_SERVIDOR = [1, 2, 4, 8, 24].map((h) => ({ valor: String(h), rotulo: h === 1 ? "1 hora" : `${h} horas` }));

/** Trancamento no servidor: vale para o Cofre todo, em qualquer aparelho e também para o acesso do Claude. */
function AutoBloqueioServidor() {
  const [horas, setHoras] = useState<number | null>(null);
  useEffect(() => { vault.preferencias.obter().then((p) => setHoras(p.auto_bloqueio_horas ?? 4)).catch(() => setHoras(null)); }, []);
  if (horas === null) return null;
  return (
    <Linha titulo="Trancar no servidor sem uso" descricao="O servidor tranca o Cofre depois deste tempo sem ninguém usar (no app ou pelo Claude). Vale para todos os aparelhos.">
      <SeletorEcos valor={String(horas)} ariaLabel="Trancar no servidor sem uso" classe="cofre-config-btn !w-[160px] !justify-between" alinhar="dir" larguraMin={160} opcoes={OPCOES_SERVIDOR}
        onChange={(v) => { const n = Number(v); const antes = horas; setHoras(n); vault.preferencias.salvarAutoBloqueioHoras(n).catch(() => setHoras(antes)); }} />
    </Linha>
  );
}
type Estado = "carregando" | "desativado" | "ativar" | "bloqueado" | "aberto";

/** Endereço do repositório do Ecos. Vazio enquanto ele não é publicado: a aba GitHub mostra o aviso em vez de um link quebrado. */
const REPOSITORIO_URL = "";


const DUVIDAS: [string, string][] = [
  ["Esqueci a senha do Cofre. E agora?", "A senha do Cofre não pode ser recuperada: ela protege seus dados de ponta a ponta. Se você a perdeu, só é possível resetar o Cofre (Configurações › Privacidade e cofre), o que apaga os lançamentos. O servidor guarda um backup de segurança antes."],
  ["Como trago meu histórico de outro app?", "Em Backup & CSV, escolha o arquivo, confira as colunas e rode a validação antes de importar. Duplicatas são ignoradas por data, tipo, valor, descrição e conta."],
  ["Posso guardar comprovantes e notas fiscais?", "Sim. Solte o arquivo na janela do Ecos (ou compartilhe pelo celular) e ele vai para Comprovantes, ligado ao lançamento certo."],
  ["O Cofre é por pessoa ou por equipe?", "Cada espaço tem o seu: troque de equipe no menu lateral do Ecos para ajustar o Cofre daquele espaço, com senha e dados próprios."],
  ["Como bloqueio o Cofre rapidamente?", "Pela aba Segurança ou pelo menu da conta, no canto do menu lateral do Cofre. Bloquear sempre pede a senha de novo."],
];

function Linha({ titulo, descricao, children }: { titulo: string; descricao?: string; children?: ReactNode }) {
  return <div className="cofre-config-row"><div><b>{titulo}</b>{descricao && <p>{descricao}</p>}</div>{children}</div>;
}

/**
 * Categoria "Cofre" das Configurações do Ecos (a única tela de configurações, aberta do Ecos ou do Cofre).
 * As opções são por equipe: o seletor troca o espaço ativo, e o conteúdo só aparece se o Cofre daquele
 * espaço estiver destrancado; senão, pede a senha do Cofre ali mesmo.
 */
export function CofreConfigScreen({ aba }: { aba: Aba }) {
  const { espacoAtivo } = useAppUI();
  const { equipes } = useMinhasEquipes();
  const { perfil } = useAuth();
  const { notificar } = useRefreshBus();
  const [estado, setEstado] = useState<Estado>("carregando");
  const [versao, setVersao] = useState(0);
  const [podeLembrar, setPodeLembrar] = useState(false);
  const [bloqueando, setBloqueando] = useState(false);
  const [period, setPeriod] = useState<Period>(defaultPeriod);
  const [autoBloqueio, setAutoBloqueio] = useState(lerAutoBloqueioMin);

  const nomeEquipe = espacoAtivo.startsWith("equipe:") ? equipes.find((e) => e.id === espacoAtivo.slice(7))?.nome ?? "Equipe" : undefined;
  const chave = perfil ? chaveDoCofre(perfil.id, espacoAtivo) : null;
  const range = periodRange(period);
  const periodo = { data_de: range.from, data_ate: range.to };
  const valido = !!periodo.data_de && !!periodo.data_ate && periodo.data_de <= periodo.data_ate;

  useEffect(() => { let v = true; void lembrarSenhaSuportado().then((ok) => { if (v) setPodeLembrar(ok); }); return () => { v = false; }; }, []);

  const verificar = useCallback(async () => {
    try {
      if (!perfil?.cofre_ativado) { setEstado("desativado"); return; }
      const cfg = await vault.config();
      setEstado(!cfg.cofre_ativado ? "ativar" : cfg.destrancado ? "aberto" : "bloqueado");
    } catch {
      setEstado("bloqueado");
    }
  }, [perfil?.cofre_ativado]);

  // Refaz a checagem ao trocar de equipe, ao destrancar e quando o Cofre é bloqueado em qualquer lugar do app.
  useEffect(() => {
    setEstado("carregando");
    void verificar();
    const bloqueado = () => setEstado("bloqueado");
    window.addEventListener("ecos:cofre-bloqueado", bloqueado);
    return () => window.removeEventListener("ecos:cofre-bloqueado", bloqueado);
  }, [verificar, espacoAtivo, versao]);

  return (
    <div className="cofre-app" style={{ minHeight: 0, background: "transparent" }}>
      <div className="px-6 pb-8 pt-6">
        <h1 className="font-display text-xl text-text-primary">{ABAS_COFRE.find((a) => a.id === aba)?.rotulo}{nomeEquipe ? ` · ${nomeEquipe}` : ""}</h1>
        
        {aba === "valores" && <ExibicaoValores />}
        {aba !== "valores" && estado === "carregando" && <p className="mt-8 text-sm text-text-muted" role="status">Verificando Cofre…</p>}
        {aba !== "valores" && estado === "desativado" && <p className="mt-8 text-sm text-text-muted">O módulo Cofre não está ativado nesta conta ou no servidor.</p>}
        {aba !== "valores" && (estado === "bloqueado" || estado === "ativar") && (
          <VaultLockScreen
            equipe={nomeEquipe}
            primeiraVez={estado === "ativar"}
            permitirLembrar={podeLembrar}
            onSubmeter={async (senha, lembrar) => {
              if (estado === "ativar") await vault.ativar(senha); else await vault.desbloquear(senha);
              if (chave) { limparBloqueioManual(chave); if (lembrar) await lembrarSenha(chave, senha); }
              setVersao((v) => v + 1);
              notificar();
            }}
          />
        )}

        {aba !== "valores" && estado === "aberto" && (
          <div className="mt-5">
            {aba === "csv" && <div className="mb-3"><PeriodPicker value={period} onChange={setPeriod} /></div>}
            <div className="flex flex-col gap-2.5">
              {aba === "seguranca" && <>
                <Linha titulo="Bloquear agora" descricao="Oculta os dados e pede a senha do Cofre para voltar."><button type="button" className="cofre-config-btn" disabled={bloqueando} onClick={async () => { setBloqueando(true); try { await vault.bloquear(); } finally { setBloqueando(false); } }}><Lock size={14} />Bloquear Cofre</button></Linha>
                <Linha titulo="Bloquear por inatividade" descricao="O Cofre bloqueia sozinho depois deste tempo sem uso ou em segundo plano. Vale só neste aparelho.">
                  <SeletorEcos valor={String(autoBloqueio)} ariaLabel="Bloquear por inatividade" classe="cofre-config-btn !w-[160px] !justify-between" alinhar="dir" larguraMin={160} onChange={(v) => { const n = Number(v); setAutoBloqueio(n); salvarAutoBloqueioMin(n); }} opcoes={OPCOES_AUTO_BLOQUEIO} />
                </Linha>
                <AutoBloqueioServidor />
                <SenhaLembrada />
                <Linha titulo="Resetar o Cofre" descricao="Apagar tudo fica em Cofre › Privacidade e redefinição, com confirmação e backup de segurança." />
              </>}
              {aba === "csv" && <BackupsCofre />}
              {aba === "csv" && (valido ? <VaultCsv periodo={periodo} atualizar={notificar} /> : <p role="alert">Selecione um período válido.</p>)}
              {aba === "github" && <div className="cofre-config-empty"><Github size={30} /><h3>Ecos no GitHub</h3>
                {REPOSITORIO_URL
                  ? <><p>Código, versões e relatos de problemas do Ecos.</p><a className="cofre-config-btn" href={REPOSITORIO_URL} target="_blank" rel="noreferrer"><ExternalLink size={14} />Abrir repositório</a></>
                  : <p>O repositório ainda não foi publicado. Quando for, o link aparece aqui.</p>}</div>}
              {aba === "ajuda" && <>
                {DUVIDAS.map(([p, r]) => <details key={p} className="cofre-config-faq"><summary>{p}</summary><p>{r}</p></details>)}
                <Linha titulo="Precisa de mais ajuda?" descricao="Fale com quem administra o seu servidor do Ecos: essa pessoa acessa os registros e os backups." />
              </>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
