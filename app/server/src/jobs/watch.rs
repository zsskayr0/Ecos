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

/// Arquivo da árvore que não é nota nem tarefa (o que o Canvas mostra como cartão de arquivo).
#[derive(Clone, Debug, PartialEq)]
pub struct ArquivoSolto {
    /// Caminho relativo à pasta do espaço, com `/` (`Pasta/foto.png`, `Pasta/_anexos/<id>/doc.pdf`).
    pub rel: String,
    pub tamanho: u64,
    pub modificado: std::time::SystemTime,
}

type MapaSoltos = std::collections::HashMap<std::path::PathBuf, Vec<ArquivoSolto>>;

/// Arquivos soltos de cada espaço (pasta do espaço → arquivos), montados pela varredura periódica. `None` antes da
/// primeira varredura e depois que o `notify` assume (a varredura para e a lista envelheceria).
static ARQUIVOS_SOLTOS: std::sync::RwLock<Option<std::sync::Arc<MapaSoltos>>> = std::sync::RwLock::new(None);

fn publicar_soltos(mapa: Option<MapaSoltos>) {
    if let Ok(mut g) = ARQUIVOS_SOLTOS.write() {
        *g = mapa.map(std::sync::Arc::new);
    }
}

/// Arquivos soltos do espaço segundo a última varredura do vigia, sem tocar no disco. `None`: o vigia não tem a lista
/// (boot ainda varrendo, ou o `notify` desligou a varredura); quem pede varre por conta própria.
pub fn arquivos_soltos(dir_espaco: &std::path::Path) -> Option<Vec<ArquivoSolto>> {
    let guarda = ARQUIVOS_SOLTOS.read().ok()?;
    let mapa = guarda.as_ref()?;
    Some(mapa.get(dir_espaco).cloned().unwrap_or_default())
}

/// Arquivo que o Canvas mostra (as mesmas regras de `grafico::varrer`): nada interno (`.algo`, `.ecos-tmp`) e, dentro
/// de `_anexos/`, só `_anexos/<id>/<arquivo>`. `partes` são os componentes do caminho relativo ao espaço.
fn e_solto(partes: &[String]) -> bool {
    let Some(nome) = partes.last() else { return false };
    if nome.starts_with('.') || nome.ends_with(".ecos-tmp") || nome.to_ascii_lowercase().ends_with(".md") {
        return false;
    }
    let pastas = &partes[..partes.len() - 1];
    match pastas.iter().position(|p| p == "_anexos") {
        // `_anexos` direto numa pasta normal, com um nível (o id do dono) até o arquivo.
        Some(i) => i + 2 == partes.len() - 1 && pastas[..i].iter().all(|p| !p.starts_with('.')),
        None => pastas.iter().all(|p| !p.starts_with('.')),
    }
}

/// Para os testes: a lista de arquivos soltos que uma varredura completa monta.
#[cfg(test)]
pub(crate) fn soltos_para_teste(raiz: &std::path::Path) -> MapaSoltos {
    varrer_arvore(raiz, None, true).soltos
}

/// O que uma varredura produz: a assinatura (decide o reindex), o mtime de cada pasta e os arquivos soltos.
#[derive(Default)]
struct Varredura {
    assinatura: Assinatura,
    pastas: std::collections::HashMap<std::path::PathBuf, std::time::SystemTime>,
    soltos: MapaSoltos,
    /// Tamanho e data de cada arquivo solto pelo caminho absoluto, para a próxima varredura não reler.
    metas: std::collections::HashMap<std::path::PathBuf, (u64, std::time::SystemTime)>,
}

/// De quanto em quanto tempo o tamanho dos arquivos soltos é relido mesmo com a pasta igual (um arquivo trocado no
/// lugar não muda o mtime da pasta).
const RELER_SOLTOS: Duration = Duration::from_secs(600);

/// Só o que muda o índice entra na assinatura: `.md`, `.pdf` e as pastas (pasta vazia criada ou apagada por fora).
/// Mídia (`.ecos_app/Media`, o `src/` legado) e `_anexos/` ficam fora dela: antes cada imagem custava um `stat` pelo
/// disco das notas a cada 5 s.
///
/// Na mesma passada sai a lista de arquivos soltos do Canvas. O tamanho e a data deles só são lidos do disco para
/// arquivo novo ou de pasta que mudou; o resto vem da varredura anterior. Com `reler`, tudo é lido de novo.
fn varrer_arvore(raiz: &std::path::Path, anterior: Option<&Varredura>, reler: bool) -> Varredura {
    let mut out = Varredura::default();
    let ler = |e: &walkdir::DirEntry| e.metadata().ok().map(|m| (if m.is_dir() { 0 } else { m.len() }, m.modified().unwrap_or(std::time::UNIX_EPOCH)));
    for (_, dir) in crate::espacos::listar(raiz) {
        let midia = dir.join(crate::espacos::APP_DIR).join("Media");
        let mut soltos = Vec::new();
        for e in walkdir::WalkDir::new(&dir).into_iter().filter_entry(|e| e.path() != midia).filter_map(|e| e.ok()) {
            let partes: Vec<String> = match e.path().strip_prefix(&dir) {
                Ok(rel) => rel.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect(),
                Err(_) => continue,
            };
            let fora_do_indice = partes.first().is_some_and(|p| p == "src") || partes.iter().any(|p| p == "_anexos");
            if e.file_type().is_dir() {
                let Some((_, mtime)) = ler(&e) else { continue };
                out.pastas.insert(e.path().to_path_buf(), mtime);
                if e.depth() > 0 && !fora_do_indice {
                    out.assinatura.insert(e.path().to_path_buf(), (0, mtime));
                }
                continue;
            }
            if !e.file_type().is_file() {
                continue;
            }
            let ext = e.path().extension().and_then(|x| x.to_str()).map(|x| x.to_ascii_lowercase()).unwrap_or_default();
            let indexavel = !fora_do_indice && (ext == "md" || ext == "pdf");
            let solto = e_solto(&partes);
            if !indexavel && !solto {
                continue;
            }
            // A pasta já foi vista nesta passada (o walkdir entrega a pasta antes do que há nela).
            let pasta_igual = !reler && e.path().parent().is_some_and(|pai| out.pastas.get(pai).is_some() && anterior.and_then(|a| a.pastas.get(pai)) == out.pastas.get(pai));
            let reaproveitada = if indexavel || !pasta_igual { None } else { anterior.and_then(|a| a.metas.get(e.path()).copied()) };
            let Some((tamanho, modificado)) = reaproveitada.or_else(|| ler(&e)) else { continue };
            if indexavel {
                out.assinatura.insert(e.path().to_path_buf(), (tamanho, modificado));
            }
            if solto {
                out.metas.insert(e.path().to_path_buf(), (tamanho, modificado));
                soltos.push(ArquivoSolto { rel: partes.join("/"), tamanho, modificado });
            }
        }
        out.soltos.insert(dir, soltos);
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
        let mut relida = std::time::Instant::now();
        // Varre, publica os arquivos soltos para o Canvas e devolve quanto a passada levou.
        let mut medir = |anterior: Option<&Varredura>| {
            let reler = relida.elapsed() >= RELER_SOLTOS;
            if reler {
                relida = std::time::Instant::now();
            }
            let t = std::time::Instant::now();
            let v = varrer_arvore(&raiz, anterior, reler);
            publicar_soltos(Some(v.soltos.clone()));
            (v, t.elapsed())
        };
        let (mut ultima, mut custo) = medir(None);
        let intervalo = |c: Duration| (c * 10).clamp(Duration::from_secs(10), Duration::from_secs(60));
        let soltos: usize = ultima.soltos.values().map(Vec::len).sum();
        tracing::info!(arquivos = ultima.assinatura.len(), soltos, ms = custo.as_millis() as u64, intervalo_s = intervalo(custo).as_secs(), "watcher: varredura periódica ligada");
        loop {
            std::thread::sleep(intervalo(custo));
            if NOTIFY_FUNCIONA.load(Ordering::Relaxed) {
                // Sem varredura a lista do Canvas envelheceria: ele volta a varrer por conta própria.
                publicar_soltos(None);
                tracing::info!("watcher: o notify recebe eventos externos; varredura periódica desligada");
                return;
            }
            let (atual, c) = medir(Some(&ultima));
            custo = c;
            if atual.assinatura == ultima.assinatura {
                ultima = atual;
                continue;
            }
            let mudancas = mudancas_externas(&state, &ultima.assinatura, &atual.assinatura);
            // Só o que o servidor mesmo escreveu (rotas já reindexaram esses itens): nada a reconstruir.
            if mudancas.is_empty() {
                ultima = atual;
                continue;
            }
            let incremental = como_incremental(&state, &mudancas, &ultima.assinatura);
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
            (ultima, custo) = medir(Some(&atual));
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

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn soltos_reaproveitam_o_que_nao_mudou_e_veem_arquivo_novo() {
        let raiz = std::env::temp_dir().join(format!("ecos-vigia-soltos-{}-{}", std::process::id(), ulid::Ulid::new()));
        let esp = raiz.join("Dono");
        std::fs::create_dir_all(esp.join("Fotos")).unwrap();
        std::fs::write(esp.join(crate::espacos::MARCADOR), "pessoal:u1").unwrap();
        std::fs::write(esp.join("Fotos/a.png"), "aaaa").unwrap();
        let primeira = varrer_arvore(&raiz, None, true);
        assert_eq!(primeira.soltos[&esp].iter().map(|a| a.rel.as_str()).collect::<Vec<_>>(), ["Fotos/a.png"]);

        // Pasta igual: o tamanho vem da passada anterior, sem reler o arquivo.
        let segunda = varrer_arvore(&raiz, Some(&primeira), false);
        assert_eq!(segunda.soltos[&esp], primeira.soltos[&esp]);

        // Arquivo novo: aparece na próxima passada (a pasta mudou).
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(esp.join("Fotos/b.jpg"), "bb").unwrap();
        let terceira = varrer_arvore(&raiz, Some(&segunda), false);
        let mut rels: Vec<_> = terceira.soltos[&esp].iter().map(|a| (a.rel.clone(), a.tamanho)).collect();
        rels.sort();
        let _ = std::fs::remove_dir_all(&raiz);
        assert_eq!(rels, [("Fotos/a.png".to_string(), 4), ("Fotos/b.jpg".to_string(), 2)]);
        // Os soltos nunca entram na assinatura do índice.
        assert!(!terceira.assinatura.keys().any(|p| p.extension().is_some_and(|x| x == "png" || x == "jpg")));
    }
}
