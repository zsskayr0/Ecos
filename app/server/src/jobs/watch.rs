//! Watch da árvore de cada espaço (seção 4: "recálculo incremental disparado
//! por evento de escrita relevante"). Roda numa thread própria (a API do
//! `notify` é síncrona) e dispara uma reindexação completa, debounced, no
//! runtime Tokio — reindex completo é rápido o bastante pra escala pessoal
//! (seção 1.1: é cache reconstruível, não há problema em refazer inteiro).

use crate::db::reindex;
use crate::state::AppState;
use notify::{RecursiveMode, Watcher};
use crate::db::reindex_incremental::{reindexar_itens, relativo, Mudanca};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

/// Estado de cada arquivo da árvore (tamanho, mtime): permite saber QUAIS mudaram, não só que algo mudou.
type Assinatura = std::collections::HashMap<std::path::PathBuf, (u64, std::time::SystemTime)>;

/// O `notify` recebeu um evento de escrita externa de verdade (Linux nativo): a varredura periódica não é necessária.
static NOTIFY_FUNCIONA: AtomicBool = AtomicBool::new(false);

/// Só o que muda o índice entra na assinatura: `.md`, `.pdf` e as pastas (pasta vazia criada ou apagada por fora).
/// Mídia (`.ecos_app/Media`, o `src/` legado) e `_anexos/` ficam de fora: antes cada imagem custava um `stat` pelo
/// disco das notas a cada 5 s.
fn assinatura(raiz: &std::path::Path) -> Assinatura {
    let mut out = Assinatura::new();
    for (_, dir) in crate::espacos::listar(raiz) {
        let fora = [dir.join("src"), dir.join(crate::espacos::APP_DIR).join("Media")];
        let entradas = walkdir::WalkDir::new(&dir)
            .into_iter()
            .filter_entry(|e| !fora.iter().any(|f| e.path() == f) && e.file_name() != "_anexos")
            .filter_map(|e| e.ok());
        for e in entradas {
            let relevante = if e.file_type().is_dir() {
                e.depth() > 0
            } else {
                e.path().extension().and_then(|x| x.to_str()).is_some_and(|x| x.eq_ignore_ascii_case("md") || x.eq_ignore_ascii_case("pdf"))
            };
            if !relevante {
                continue;
            }
            if let Ok(m) = e.metadata() {
                out.insert(e.path().to_path_buf(), (if m.is_dir() { 0 } else { m.len() }, m.modified().unwrap_or(std::time::UNIX_EPOCH)));
            }
        }
    }
    out
}

/// Caminhos que mudaram entre duas assinaturas (e se ainda existem), descontando o que o próprio servidor escreveu
/// (o índice já os reflete).
fn mudancas_externas(state: &AppState, antes: &Assinatura, depois: &Assinatura) -> Vec<(std::path::PathBuf, bool)> {
    let raiz = &state.config.notes_root;
    let adicionados_ou_alterados = depois.iter().filter(|(p, v)| antes.get(*p) != Some(*v)).map(|(p, _)| (p.clone(), true));
    let removidos = antes.keys().filter(|p| !depois.contains_key(*p)).map(|p| (p.clone(), false));
    adicionados_ou_alterados.chain(removidos).filter(|(p, _)| !state.db.e_escrita_propria(raiz, p)).collect()
}

/// Só `.md` de dentro de um espaço (nada de `.ecos_app/`, pastas ou PDFs): dá para aplicar com o reindex incremental.
fn como_incremental(state: &AppState, mudancas: &[(std::path::PathBuf, bool)], antes: &Assinatura) -> Option<Vec<Mudanca>> {
    let raiz = &state.config.notes_root;
    let mut lista = Vec::new();
    for (p, existe) in mudancas {
        let rel = relativo(raiz, p);
        let minusculo = rel.to_ascii_lowercase();
        let md = minusculo.ends_with(".md");
        let era_pasta = antes.get(p).is_some_and(|(t, _)| *t == 0) && !md && !minusculo.ends_with(".pdf");
        // Pasta que já existia e continua lá: o mtime dela muda sempre que um arquivo entra ou sai, e esses arquivos
        // já aparecem na lista por conta própria. Pasta nova ou apagada vai para o completo (a pasta vazia conta).
        if *existe && era_pasta {
            continue;
        }
        let interno = rel.split('/').skip(1).any(|parte| crate::espacos::nome_interno(parte));
        if !md || interno || era_pasta {
            return None;
        }
        lista.push(if *existe { Mudanca::Escrito(rel) } else { Mudanca::Removido(rel) });
    }
    Some(lista)
}

/// O mesmo arquivo inválido gerava o mesmo aviso a cada reindex: só avisa quando a lista muda.
fn avisar_invalidos(erros: &[String]) {
    static ULTIMOS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    let mut ultimos = ULTIMOS.lock().unwrap_or_else(|e| e.into_inner());
    if ultimos.as_slice() != erros {
        if !erros.is_empty() {
            tracing::warn!(erros = ?erros, "reindex encontrou arquivos inválidos");
        }
        *ultimos = erros.to_vec();
    }
}

async fn reindexar_completo(state: &AppState, motivo: &'static str) {
    // `.md` soltos ainda sendo copiados voltam como `adiados`: espera estabilizar e tenta de novo.
    for _ in 0..8 {
        match reindex::reindexar_tudo(&state.db, &state.config.notes_root).await {
            Ok(r) if r.adiados > 0 => tokio::time::sleep(Duration::from_millis(2500)).await,
            Ok(r) => {
                avisar_invalidos(&r.erros);
                break;
            }
            Err(err) => {
                tracing::error!(error = %err, motivo, "reindex falhou");
                break;
            }
        }
    }
}

/// No Docker Desktop (Windows/macOS) o `notify` não recebe eventos de arquivos criados no host, então
/// um `.md` jogado direto na pasta nunca dispararia a reindexação. Este laço confere a árvore periodicamente.
/// O intervalo acompanha o custo da própria varredura (10× o que ela levou, entre 10 s e 60 s), e o laço para
/// quando o `notify` mostra que recebe eventos externos.
fn vigiar_por_varredura(state: AppState, handle: tokio::runtime::Handle) {
    std::thread::spawn(move || {
        let raiz = state.config.notes_root.clone();
        let medir = |raiz: &std::path::Path| {
            let t = std::time::Instant::now();
            let a = assinatura(raiz);
            (a, t.elapsed())
        };
        let (mut ultima, mut custo) = medir(&raiz);
        let intervalo = |c: Duration| (c * 10).clamp(Duration::from_secs(10), Duration::from_secs(60));
        tracing::info!(arquivos = ultima.len(), ms = custo.as_millis() as u64, intervalo_s = intervalo(custo).as_secs(), "watcher: varredura periódica ligada");
        loop {
            std::thread::sleep(intervalo(custo));
            if NOTIFY_FUNCIONA.load(Ordering::Relaxed) {
                tracing::info!("watcher: o notify recebe eventos externos; varredura periódica desligada");
                return;
            }
            let (atual, c) = medir(&raiz);
            custo = c;
            if atual == ultima {
                continue;
            }
            let mudancas = mudancas_externas(&state, &ultima, &atual);
            // Só o que o servidor mesmo escreveu (rotas já reindexaram esses itens): nada a reconstruir.
            if mudancas.is_empty() {
                ultima = atual;
                continue;
            }
            let incremental = como_incremental(&state, &mudancas, &ultima);
            let state = state.clone();
            handle.block_on(async move {
                match incremental {
                    // Edição de `.md` por fora (outro editor, sincronizador): só esses arquivos. O incremental cai no
                    // completo sozinho quando o arquivo precisa de adoção ou foge do previsto.
                    // Só o mtime de pastas mudou (mídia ou outro arquivo fora do índice entrou ou saiu): nada a fazer.
                    Some(lista) if lista.is_empty() => {}
                    Some(lista) => {
                        if let Err(err) = reindexar_itens(&state.db, &state.config.notes_root, &lista).await {
                            tracing::error!(error = %err, "reindex incremental por varredura falhou");
                        }
                    }
                    None => reindexar_completo(&state, "varredura").await,
                }
            });
            // A própria adoção grava arquivos: reassina para não reindexar de novo por causa dela.
            (ultima, custo) = medir(&raiz);
        }
    });
}

pub fn iniciar(state: AppState) {
    // Precisa ser capturado aqui, ainda dentro do runtime Tokio de
    // `#[tokio::main]` — a thread do watcher não tem runtime próprio.
    let handle = tokio::runtime::Handle::current();
    let notes_root = state.config.notes_root.clone();
    vigiar_por_varredura(state.clone(), handle.clone());

    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        }) {
            Ok(w) => w,
            Err(err) => {
                tracing::error!(error = %err, "não foi possível iniciar o watcher de arquivos");
                return;
            }
        };

        // Vigia a raiz inteira: equipes novas criam diretórios de espaço depois do boot.
        if let Err(err) = watcher.watch(&notes_root, RecursiveMode::Recursive) {
            tracing::warn!(error = %err, pasta = %notes_root.display(), "watch falhou pra raiz das notas");
        }

        for resultado in rx.iter() {
            match resultado {
                Ok(evento) => {
                    // Mídia e dados internos não mudam o índice de Notas/Tarefas.
                    let relevante = evento.paths.iter().any(|p| {
                        let rel = p.strip_prefix(&notes_root).unwrap_or(p);
                        let mut partes = rel.components().map(|c| c.as_os_str());
                        let topo = partes.next();
                        let segundo = partes.next();
                        let terceiro = partes.next();
                        // `.ecos`, o `src/` legado e a mídia de cada espaço (`<Espaço>/.ecos_app/Media`; antes `<Espaço>/src`).
                        // Eventos e séries, também em `.ecos_app/`, continuam disparando o reindex.
                        let midia = segundo.is_some_and(|c| c == crate::espacos::APP_DIR) && terceiro.is_some_and(|c| c == "Media");
                        !(topo.is_some_and(|c| c == ".ecos" || c == "src") || segundo.is_some_and(|c| c == "src") || midia)
                    });
                    // Escritas do próprio servidor já foram aplicadas ao índice pela reindexação incremental.
                    let externo = evento.paths.iter().any(|p| !p.components().any(|c| c.as_os_str() == "_anexos") && !state.db.e_escrita_propria(&notes_root, p));
                    if !relevante || !externo { continue; }
                    NOTIFY_FUNCIONA.store(true, Ordering::Relaxed);
                    // Debounce simples: agrupa rajadas de eventos (ex. o
                    // editor grava em duas etapas) numa reindexação só.
                    std::thread::sleep(Duration::from_millis(300));
                    while rx.try_recv().is_ok() {}

                    let state = state.clone();
                    handle.spawn(async move { reindexar_completo(&state, "notify").await });
                }
                Err(err) => tracing::warn!(error = %err, "erro do watcher de arquivos"),
            }
        }
    });
}
