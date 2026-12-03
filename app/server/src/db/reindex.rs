//! Reindexação completa: varre `Notas/`/`Tarefas/` e repovoa o índice local
//! do zero. Prova em código a regra da seção 1.1 — o índice é cache
//! reconstruível, nunca fonte de verdade: apagar `ecos-index.db` e rodar
//! isto de novo devolve o mesmo estado observável (menos contadores de
//! interação, que só existem no próprio índice).

use super::IndexDb;
use chrono::{DateTime, Utc};
use ecos_core::types::{CalendarioProvider, CategoriaEvento, EventoFrontMatter, NotaFrontMatter, NotaModo, TarefaFrontMatter, TarefaPrioridade, TarefaStatus};
use ecos_core::classificar::TipoArquivo;
use ecos_core::{frontmatter, wikilink};
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use walkdir::WalkDir;

/// Converte contagens diretas em totais recursivos. Um item em
/// `Dev/Apps/Ecos` soma 1 em `Dev/Apps/Ecos`, `Dev/Apps` e `Dev`.
fn acumular_contagens_pastas(contagens: &mut HashMap<(&'static str, String, String), i64>) {
    let diretas: Vec<_> = contagens
        .iter()
        .map(|((tipo, espaco, caminho), contagem)| (*tipo, espaco.clone(), caminho.clone(), *contagem))
        .collect();
    for (tipo, espaco, caminho, contagem) in diretas {
        if contagem == 0 {
            continue;
        }
        let mut descendente = caminho.as_str();
        while let Some((pai, _)) = descendente.rsplit_once('/') {
            *contagens.entry((tipo, espaco.clone(), pai.to_string())).or_insert(0) += contagem;
            descendente = pai;
        }
    }
}

#[cfg(test)]
mod testes_contagem_pastas {
    use super::*;

    #[test]
    fn soma_itens_de_todos_os_descendentes_sem_misturar_tipo_ou_espaco() {
        let mut contagens = HashMap::from([
            (("tarefa", "pessoal:u1".into(), "Dev".into()), 2),
            (("tarefa", "pessoal:u1".into(), "Dev/Apps".into()), 3),
            (("tarefa", "pessoal:u1".into(), "Dev/Apps/Ecos".into()), 5),
            (("nota", "pessoal:u1".into(), "Dev".into()), 7),
            (("tarefa", "equipe:e1".into(), "Dev".into()), 11),
        ]);

        acumular_contagens_pastas(&mut contagens);

        assert_eq!(contagens.get(&("tarefa", "pessoal:u1".into(), "Dev".into())), Some(&10));
        assert_eq!(contagens.get(&("tarefa", "pessoal:u1".into(), "Dev/Apps".into())), Some(&8));
        assert_eq!(contagens.get(&("tarefa", "pessoal:u1".into(), "Dev/Apps/Ecos".into())), Some(&5));
        assert_eq!(contagens.get(&("nota", "pessoal:u1".into(), "Dev".into())), Some(&7));
        assert_eq!(contagens.get(&("tarefa", "equipe:e1".into(), "Dev".into())), Some(&11));
    }
}

fn nota_modo_str(modo: NotaModo) -> &'static str {
    match modo {
        NotaModo::Texto => "texto",
        NotaModo::Pagina => "pagina",
    }
}

fn tarefa_status_str(status: TarefaStatus) -> &'static str {
    match status {
        TarefaStatus::Pendente => "pendente",
        TarefaStatus::Concluida => "concluida",
        TarefaStatus::Arquivada => "arquivada",
    }
}

fn tarefa_prioridade_str(prioridade: TarefaPrioridade) -> &'static str {
    match prioridade {
        TarefaPrioridade::Baixa => "baixa",
        TarefaPrioridade::Media => "media",
        TarefaPrioridade::Alta => "alta",
    }
}

fn calendario_provider_str(provider: CalendarioProvider) -> &'static str {
    match provider {
        CalendarioProvider::Google => "google",
        CalendarioProvider::Microsoft => "microsoft",
    }
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct ResultadoReindex {
    pub notas: usize,
    pub tarefas: usize,
    pub eventos: usize,
    pub documentos: usize,
    pub erros: Vec<String>,
    /// `.md` soltos ainda sendo escritos/copiados: a adoção espera o arquivo estabilizar.
    pub adiados: usize,
}

#[derive(Debug)]
pub(super) struct NotaColetada {
    pub(super) front_matter: NotaFrontMatter,
    pub(super) body: String,
    pub(super) caminho_relativo: String,
    pub(super) pasta_id: Option<String>,
    pub(super) hash_conteudo: String,
    /// Tamanho do arquivo em bytes (o texto lido), para o gráfico não precisar de `stat`.
    pub(super) tamanho_bytes: i64,
}

#[derive(Debug)]
pub(super) struct TarefaColetada {
    pub(super) front_matter: TarefaFrontMatter,
    pub(super) caminho_relativo: String,
    pub(super) pasta_id: Option<String>,
    /// mtime do arquivo — reserva de `atualizado_em` para tarefas anteriores ao campo.
    pub(super) modificado_em: Option<DateTime<Utc>>,
    pub(super) body: String,
    pub(super) tamanho_bytes: i64,
}

#[derive(Debug)]
pub(super) struct EventoColetado {
    pub(super) front_matter: EventoFrontMatter,
    pub(super) caminho_relativo: String,
    pub(super) tamanho_bytes: i64,
}

#[derive(Debug)]
struct DocumentoColetado {
    caminho_relativo: String,
    nome: String,
    tamanho_bytes: i64,
    hash_conteudo: String,
    pasta_id: Option<String>,
}

/// Exceções como o front as recebe (datas em RFC 3339, campos ausentes = herdados da série).
fn excecoes_json(excecoes: &[ecos_core::types::Excecao]) -> String {
    let itens: Vec<serde_json::Value> = excecoes
        .iter()
        .map(|x| {
            serde_json::json!({
                "original": x.original.to_rfc3339(), "cancelada": x.cancelada, "titulo": x.titulo,
                "inicio": x.inicio.map(|d| d.to_rfc3339()), "fim": x.fim.map(|d| d.to_rfc3339()),
                "local": x.local, "descricao": x.descricao, "sync_pendente": x.sync_pendente,
            })
        })
        .collect();
    serde_json::to_string(&itens).unwrap_or_else(|_| "[]".into())
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Componente `_anexos` em qualquer nível — nunca conteúdo navegável em si
/// (seção 1.3: fotos/desenhos/páginas ficam ao lado do `.md`, não são
/// Nota/Documento/Pasta próprios).
pub(super) fn dentro_de_anexos(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str() == "_anexos")
}

/// Percorre a árvore do espaço sem entrar no que é interno (`.ecos_app/`, ocultos, `_anexos/`): na árvore única os
/// eventos, as séries e a mídia moram dentro do próprio espaço e não são conteúdo da pessoa.
/// Cache do que o reindex completo lê do disco, por arquivo: texto dos `.md` e hash dos PDFs, válidos enquanto
/// (tamanho, mtime) não mudarem. Antes, cada reindex relia todos os `.md` (5,7 MB) e todos os PDFs (56 MB, com SHA-256)
/// pelo disco das notas, lento no Docker do Windows; agora só o que mudou é relido. Um `stat` por arquivo continua.
#[derive(Clone)]
enum Lido {
    Texto(std::sync::Arc<str>),
    HashPdf { tamanho: i64, hash: std::sync::Arc<str> },
}

type ChaveLida = (u64, std::time::SystemTime);
static CACHE_LIDOS: std::sync::LazyLock<std::sync::Mutex<HashMap<std::path::PathBuf, (ChaveLida, Lido)>>> = std::sync::LazyLock::new(Default::default);

fn chave_lida(m: &std::fs::Metadata) -> ChaveLida {
    (m.len(), m.modified().unwrap_or(std::time::UNIX_EPOCH))
}

fn do_cache(path: &Path, chave: ChaveLida) -> Option<Lido> {
    let cache = CACHE_LIDOS.lock().unwrap_or_else(|e| e.into_inner());
    cache.get(path).filter(|(c, _)| *c == chave).map(|(_, l)| l.clone())
}

fn guardar(path: &Path, chave: ChaveLida, lido: Lido) {
    CACHE_LIDOS.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf(), (chave, lido));
}

/// Texto de um `.md` (do cache quando o arquivo não mudou) e o mtime dele.
fn ler_texto(path: &Path) -> std::io::Result<(String, Option<std::time::SystemTime>)> {
    let m = std::fs::metadata(path)?;
    let chave = chave_lida(&m);
    if let Some(Lido::Texto(t)) = do_cache(path, chave) {
        return Ok((t.to_string(), m.modified().ok()));
    }
    let texto = std::fs::read_to_string(path)?;
    guardar(path, chave, Lido::Texto(texto.as_str().into()));
    Ok((texto, m.modified().ok()))
}

/// Tamanho e SHA-256 de um PDF, relendo o arquivo só quando ele mudou.
fn hash_pdf(path: &Path) -> std::io::Result<(i64, String)> {
    let m = std::fs::metadata(path)?;
    let chave = chave_lida(&m);
    if let Some(Lido::HashPdf { tamanho, hash }) = do_cache(path, chave) {
        return Ok((tamanho, hash.to_string()));
    }
    let bytes = std::fs::read(path)?;
    let (tamanho, hash) = (bytes.len() as i64, hex(&Sha256::digest(&bytes)));
    guardar(path, chave, Lido::HashPdf { tamanho, hash: hash.as_str().into() });
    Ok((tamanho, hash))
}

/// Arquivo comum (sem `stat`: o tipo vem do `readdir`); link simbólico segue o destino, como o `is_file()` de antes.
fn e_arquivo(entry: &walkdir::DirEntry) -> bool {
    entry.file_type().is_file() || (entry.path_is_symlink() && entry.path().is_file())
}

fn caminhar(raiz: &Path) -> impl Iterator<Item = walkdir::DirEntry> {
    WalkDir::new(raiz)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !crate::espacos::nome_interno(&e.file_name().to_string_lossy()))
        .filter_map(|e| e.ok())
}

/// Caminho da pasta-pai relativo à raiz da árvore (`Notas/` ou `Tarefas/`),
/// com `/` como separador sempre (independente do SO) — `None` = raiz. Ver
/// seção 1.3 ("Pasta não tem `id` persistido... é derivada, a cada reindex,
/// direto da árvore de diretórios").
pub(super) fn pasta_relativa(raiz: &Path, arquivo: &Path) -> Option<String> {
    let pai = arquivo.parent()?;
    if pai == raiz {
        return None;
    }
    let relativo = pai.strip_prefix(raiz).ok()?;
    if relativo.as_os_str().is_empty() {
        return None;
    }
    Some(relativo.to_string_lossy().replace('\\', "/"))
}

fn caminho_relativo_str(vault_root: &Path, arquivo: &Path) -> String {
    arquivo
        .strip_prefix(vault_root)
        .unwrap_or(arquivo)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Todo diretório sob `raiz_arvore` (recursivo), como caminho relativo a
/// ela — inclui pastas vazias, que também precisam aparecer em `GET
/// /pastas` (seção 11.5) mesmo sem nenhum item direto ainda.
fn enumerar_pastas(raiz_arvore: &Path) -> Vec<String> {
    let mut out = Vec::new();
    if !raiz_arvore.exists() {
        return out;
    }
    for entry in caminhar(raiz_arvore).filter(|e| e.depth() >= 1) {
        if !entry.file_type().is_dir() || dentro_de_anexos(entry.path()) {
            continue;
        }
        if let Ok(relativo) = entry.path().strip_prefix(raiz_arvore) {
            if !relativo.as_os_str().is_empty() {
                out.push(relativo.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    out
}

/// Tempo sem mexer no arquivo antes de adotá-lo (cópia/gravação em andamento).
const ESTABILIZAR: std::time::Duration = std::time::Duration::from_secs(2);

enum Adocao {
    Adotado(String),
    Adiado,
    Falhou(String),
}

/// `.md` solto em `Notas/`, classificado como nota, sem front-matter válido: completa o bloco (o corpo
/// nunca muda) e grava de forma atômica. Se a gravação falhar (somente leitura,
/// aberto em outro programa) a nota fica de fora e o erro é registrado — sem o
/// `id` gravado no arquivo ela mudaria de identidade a cada reindex.
fn adotar_arquivo(path: &Path, raw: &str) -> Adocao {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(err) => return Adocao::Falhou(format!("falha ao ler metadados ({err})")),
    };
    let modificado = meta.modified().unwrap_or_else(|_| std::time::SystemTime::now());
    if modificado.elapsed().map(|d| d < ESTABILIZAR).unwrap_or(false) {
        return Adocao::Adiado;
    }
    let atualizado: chrono::DateTime<chrono::Utc> = modificado.into();
    let criado: chrono::DateTime<chrono::Utc> = meta.created().map(Into::into).unwrap_or(atualizado);
    let criado = criado.min(atualizado);
    let nome = path.file_stem().and_then(|n| n.to_str()).unwrap_or("Sem título");

    let novo = match ecos_core::adotar::adotar(raw, nome, criado, atualizado) {
        Ok(Some(novo)) => novo,
        Ok(None) => return Adocao::Falhou("front-matter inválido".to_string()),
        Err(err) => return Adocao::Falhou(format!("front-matter inválido ({err})")),
    };
    let tmp = path.with_extension("md.ecos-tmp");
    let gravou = std::fs::write(&tmp, &novo).and_then(|_| std::fs::rename(&tmp, path));
    if let Err(err) = gravou {
        let _ = std::fs::remove_file(&tmp);
        tracing::warn!(arquivo = %path.display(), error = %err, "não foi possível gravar o front-matter da nota adotada");
        return Adocao::Falhou(format!("não foi possível gravar o front-matter ({err})"));
    }
    tracing::info!(arquivo = %path.display(), "nota adotada: front-matter criado");
    Adocao::Adotado(novo)
}

/// Varre uma árvore do espaço (`Notas/` ou `Tarefas/`) e classifica cada `.md` pelo conteúdo (`tipo` ou inferência,
/// ver `ecos_core::classificar`): uma Tarefa pode morar em `Notas/` e vice-versa. `pasta_id` é relativo à árvore,
/// então `Notas/Trabalho` e `Tarefas/Trabalho` dão a mesma pasta. A adoção de `.md` soltos só acontece onde
/// `adotar` (hoje só `Notas/`); evento fora de `Eventos/` é ignorado com aviso.
pub(super) fn coletar_arvore(
    vault_root: &Path,
    raiz_arvore: &Path,
    padrao: TipoArquivo,
    adotar: bool,
    erros: &mut Vec<String>,
    adiados: &mut usize,
) -> (Vec<NotaColetada>, Vec<TarefaColetada>) {
    let mut notas = Vec::new();
    let mut tarefas = Vec::new();
    if !raiz_arvore.exists() {
        return (notas, tarefas);
    }
    for entry in caminhar(raiz_arvore) {
        let path = entry.path();
        // Extensão antes do tipo: imagens e outros arquivos não pagam nem o `stat`.
        if path.extension().and_then(|e| e.to_str()) != Some("md") || !e_arquivo(&entry) || dentro_de_anexos(path) {
            continue;
        }
        let (mut raw, mtime) = match ler_texto(path) {
            Ok(v) => v,
            Err(err) => {
                erros.push(format!("{}: falha ao ler ({err})", path.display()));
                continue;
            }
        };
        match ecos_core::classificar::classificar_com_padrao(&raw, padrao) {
            TipoArquivo::Tarefa => match frontmatter::parse::<TarefaFrontMatter>(&raw) {
                Ok(doc) => tarefas.push(TarefaColetada {
                    pasta_id: pasta_relativa(raiz_arvore, path),
                    caminho_relativo: caminho_relativo_str(vault_root, path),
                    modificado_em: mtime.map(DateTime::<Utc>::from),
                    body: doc.body,
                    front_matter: doc.front_matter,
                    tamanho_bytes: raw.len() as i64,
                }),
                Err(err) => erros.push(format!("{}: front-matter inválido ({err})", path.display())),
            },
            TipoArquivo::Evento => erros.push(format!("{}: evento fora de {}/ ignorado", path.display(), crate::eventos_fs::DIR)),
            TipoArquivo::Nota => {
                if frontmatter::parse::<NotaFrontMatter>(&raw).is_err() {
                    if !adotar {
                        erros.push(format!("{}: front-matter inválido", path.display()));
                        continue;
                    }
                    match adotar_arquivo(path, &raw) {
                        Adocao::Adotado(novo) => raw = novo,
                        Adocao::Adiado => {
                            *adiados += 1;
                            continue;
                        }
                        Adocao::Falhou(msg) => {
                            erros.push(format!("{}: {msg}", path.display()));
                            continue;
                        }
                    }
                }
                match frontmatter::parse::<NotaFrontMatter>(&raw) {
                    Ok(doc) => notas.push(NotaColetada {
                        pasta_id: pasta_relativa(raiz_arvore, path),
                        caminho_relativo: caminho_relativo_str(vault_root, path),
                        hash_conteudo: hex(&Sha256::digest(raw.as_bytes())),
                        front_matter: doc.front_matter,
                        body: doc.body,
                        tamanho_bytes: raw.len() as i64,
                    }),
                    Err(err) => erros.push(format!("{}: front-matter inválido ({err})", path.display())),
                }
            }
        }
    }
    (notas, tarefas)
}

fn coletar_eventos(vault_root: &Path, eventos_dir: &Path, erros: &mut Vec<String>) -> Vec<EventoColetado> {
    let mut out = Vec::new();
    if !eventos_dir.exists() {
        return out;
    }
    for entry in WalkDir::new(eventos_dir).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") || !e_arquivo(&entry) {
            continue;
        }
        let raw = match ler_texto(path) {
            Ok((v, _)) => v,
            Err(err) => {
                erros.push(format!("{}: falha ao ler ({err})", path.display()));
                continue;
            }
        };
        match frontmatter::parse::<EventoFrontMatter>(&raw) {
            Ok(doc) => out.push(EventoColetado { caminho_relativo: caminho_relativo_str(vault_root, path), front_matter: doc.front_matter, tamanho_bytes: raw.len() as i64 }),
            Err(err) => erros.push(format!("{}: front-matter inválido ({err})", path.display())),
        }
    }
    out
}

/// Documento (PDF) — mesma árvore de `Notas/`, sem front-matter, identidade
/// por hash de conteúdo (seção 1.3).
fn coletar_documentos(vault_root: &Path, notas_dir: &Path, erros: &mut Vec<String>) -> Vec<DocumentoColetado> {
    let mut out = Vec::new();
    if !notas_dir.exists() {
        return out;
    }
    for entry in caminhar(notas_dir) {
        let path = entry.path();
        let e_pdf = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("pdf")).unwrap_or(false);
        if !e_pdf || !e_arquivo(&entry) || dentro_de_anexos(path) {
            continue;
        }
        match hash_pdf(path) {
            Ok((tamanho_bytes, hash_conteudo)) => out.push(DocumentoColetado {
                caminho_relativo: caminho_relativo_str(vault_root, path),
                nome: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                tamanho_bytes,
                hash_conteudo,
                pasta_id: pasta_relativa(notas_dir, path),
            }),
            Err(err) => erros.push(format!("{}: falha ao ler ({err})", path.display())),
        }
    }
    out
}

/// Grava (substitui) um evento e os vínculos dele com tarefas e notas que existem no índice. Usado pela reindexação
/// completa (depois de notas e tarefas) e pela incremental, para as duas produzirem as mesmas linhas.
pub(super) fn gravar_evento(tx: &rusqlite::Connection, item: &EventoColetado) -> rusqlite::Result<()> {
    let fm = &item.front_matter;
    tx.execute("DELETE FROM evento_tarefa WHERE evento_id = ?1", [&fm.id])?;
    tx.execute("DELETE FROM evento_nota WHERE evento_id = ?1", [&fm.id])?;
    tx.execute(
        "INSERT OR REPLACE INTO evento (id, caminho_arquivo, titulo, inicio, fim, dia_inteiro, fuso, local, categoria_id, \
         visibilidade, rrule, espaco, google_calendar_id, google_event_id, google_etag, google_updated, sync_pendente, \
         criado_em, atualizado_em, criado_por, excecoes, recorrencia_extra, excecoes_pendentes, cor, tamanho_bytes) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
        params![
            fm.id,
            item.caminho_relativo,
            fm.titulo,
            fm.inicio.to_rfc3339(),
            fm.fim.to_rfc3339(),
            fm.dia_inteiro,
            fm.fuso,
            fm.local,
            fm.categoria_id,
            fm.visibilidade.como_str(),
            fm.rrule,
            fm.espaco.to_string(),
            fm.google.calendar_id,
            fm.google.event_id,
            fm.google.etag,
            fm.google.updated.map(|d| d.to_rfc3339()),
            fm.sync_pendente,
            fm.criado_em.to_rfc3339(),
            fm.atualizado_em.to_rfc3339(),
            fm.criado_por,
            excecoes_json(&fm.excecoes),
            serde_json::to_string(&fm.recorrencia_extra).unwrap_or_else(|_| "[]".into()),
            fm.excecoes.iter().filter(|x| x.sync_pendente).count() as i64,
            fm.cor,
            item.tamanho_bytes,
        ],
    )?;
    // Vínculos para itens que não existem mais são descartados (sem erro).
    for tarefa_id in &fm.tarefas {
        tx.execute("INSERT OR IGNORE INTO evento_tarefa (evento_id, tarefa_id) SELECT ?1, id FROM tarefa WHERE id = ?2", params![fm.id, tarefa_id])?;
    }
    for nota_id in &fm.notas {
        tx.execute("INSERT OR IGNORE INTO evento_nota (evento_id, nota_id) SELECT ?1, id FROM nota WHERE id = ?2", params![fm.id, nota_id])?;
    }
    Ok(())
}

/// Grava (upsert) uma nota com tags e FTS. Usado pela reindexação completa e pela incremental, o que garante que as
/// duas produzam as mesmas linhas. `existente` = já havia linha: limpa tags/FTS antigos e preserva os campos que só
/// existem no índice (contador de acessos, OCR). `ocr` entra no FTS.
pub(super) fn gravar_nota(tx: &rusqlite::Connection, item: &NotaColetada, existente: bool, ocr: Option<&str>) -> rusqlite::Result<()> {
    let fm = &item.front_matter;
    tx.execute(
        "INSERT INTO nota (id, caminho_arquivo, titulo, modo, pasta_id, espaco, criado_em, \
         atualizado_em, ultima_revisao_em, hash_conteudo, contagem_acessos_7d, ocr_texto_busca, criado_por, arquivada, tamanho_bytes) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, NULL, (SELECT id FROM usuario WHERE id = ?11), ?12, ?13) \
         ON CONFLICT (id) DO UPDATE SET caminho_arquivo = excluded.caminho_arquivo, titulo = excluded.titulo, modo = excluded.modo, \
         pasta_id = excluded.pasta_id, espaco = excluded.espaco, criado_em = excluded.criado_em, atualizado_em = excluded.atualizado_em, \
         ultima_revisao_em = excluded.ultima_revisao_em, hash_conteudo = excluded.hash_conteudo, criado_por = excluded.criado_por, arquivada = excluded.arquivada, tamanho_bytes = excluded.tamanho_bytes",
        params![
            fm.id,
            item.caminho_relativo,
            fm.titulo,
            nota_modo_str(fm.modo),
            item.pasta_id,
            fm.espaco.to_string(),
            fm.criado_em.to_rfc3339(),
            fm.atualizado_em.to_rfc3339(),
            fm.ultima_revisao_em.map(|d| d.to_rfc3339()),
            item.hash_conteudo,
            fm.criado_por,
            fm.arquivada,
            item.tamanho_bytes,
        ],
    )?;
    if existente {
        tx.execute("DELETE FROM nota_tag WHERE nota_id = ?1", [&fm.id])?;
        tx.execute("DELETE FROM nota_fts WHERE id = ?1", [&fm.id])?;
    }
    // O índice guarda o nome canônico; o arquivo mantém a grafia original até a pessoa renomear.
    for tag in fm.tags.iter().filter_map(|t| ecos_core::tags::canonica(t)) {
        tx.execute("INSERT OR IGNORE INTO nota_tag (nota_id, tag) VALUES (?1, ?2)", params![fm.id, tag])?;
    }
    tx.execute("INSERT INTO nota_fts (id, titulo, corpo, ocr_texto_busca) VALUES (?1, ?2, ?3, ?4)", params![fm.id, fm.titulo, item.body, ocr])?;
    Ok(())
}

/// Grava (upsert) uma tarefa com tags, tempo registrado e FTS (ver `gravar_nota`).
pub(super) fn gravar_tarefa(tx: &rusqlite::Connection, item: &TarefaColetada, existente: bool) -> rusqlite::Result<()> {
    let fm = &item.front_matter;
    tx.execute(
        "INSERT INTO tarefa (id, caminho_arquivo, titulo, status, scheduled_at, duration_min, \
         due_date, prioridade, pasta_id, espaco, evento_provider, evento_event_id, evento_synced_at, criado_em, criado_por, atualizado_em, concluida_em, serie_id, ocorrencia_data, resumo_cartao, tamanho_bytes) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, (SELECT id FROM usuario WHERE id = ?15), ?16, ?17, ?18, ?19, ?20, ?21) \
         ON CONFLICT (id) DO UPDATE SET caminho_arquivo = excluded.caminho_arquivo, titulo = excluded.titulo, status = excluded.status, \
         scheduled_at = excluded.scheduled_at, duration_min = excluded.duration_min, due_date = excluded.due_date, prioridade = excluded.prioridade, \
         pasta_id = excluded.pasta_id, espaco = excluded.espaco, evento_provider = excluded.evento_provider, evento_event_id = excluded.evento_event_id, \
         evento_synced_at = excluded.evento_synced_at, criado_em = excluded.criado_em, criado_por = excluded.criado_por, atualizado_em = excluded.atualizado_em, \
         concluida_em = excluded.concluida_em, serie_id = excluded.serie_id, ocorrencia_data = excluded.ocorrencia_data, resumo_cartao = excluded.resumo_cartao, tamanho_bytes = excluded.tamanho_bytes",
        params![
            fm.id,
            item.caminho_relativo,
            fm.titulo,
            tarefa_status_str(fm.status),
            fm.scheduled_at.map(|d| d.to_rfc3339()),
            fm.duration_min,
            fm.due_date.map(|d| d.to_string()),
            tarefa_prioridade_str(fm.prioridade),
            item.pasta_id,
            fm.espaco.to_string(),
            fm.evento_externo.provider.map(calendario_provider_str),
            fm.evento_externo.event_id,
            fm.evento_externo.synced_at.map(|d| d.to_rfc3339()),
            fm.criado_em.to_rfc3339(),
            fm.criado_por,
            fm.atualizado_em.or(item.modificado_em).unwrap_or(fm.criado_em).to_rfc3339(),
            // Concluída antes do campo existir: a última edição é a melhor aproximação até a próxima mudança de status.
            (if fm.status == TarefaStatus::Concluida { fm.concluida_em.or(fm.atualizado_em).or(item.modificado_em) } else { None }).map(|d| d.to_rfc3339()),
            fm.serie.as_ref().map(|s| s.serie_id.clone()),
            fm.serie.as_ref().map(|s| s.data.to_string()),
            // Resumo do cartão já pronto: a lista de tarefas não precisa abrir o arquivo de cada uma.
            crate::routes::tarefas::resumo_do_cartao(&fm.subtarefas, &item.body).to_string(),
            item.tamanho_bytes,
        ],
    )?;
    if existente {
        tx.execute("DELETE FROM tarefa_tag WHERE tarefa_id = ?1", [&fm.id])?;
        tx.execute("DELETE FROM tarefa_time_entry WHERE tarefa_id = ?1", [&fm.id])?;
        tx.execute("DELETE FROM tarefa_fts WHERE id = ?1", [&fm.id])?;
    }
    for tag in fm.tags.iter().filter_map(|t| ecos_core::tags::canonica(t)) {
        tx.execute("INSERT OR IGNORE INTO tarefa_tag (tarefa_id, tag) VALUES (?1, ?2)", params![fm.id, tag])?;
    }
    // Tempo alocado/trabalhado: a fonte é o front-matter; a tabela só o espelha.
    for t in &fm.tempo {
        tx.execute(
            "INSERT OR REPLACE INTO tarefa_time_entry (id, tarefa_id, tipo, inicio_em, fim_em, duracao_min, foco, criado_em) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![t.id, fm.id, t.tipo.como_str(), t.inicio_em.to_rfc3339(), (t.inicio_em + chrono::Duration::minutes(t.duracao_min)).to_rfc3339(), t.duracao_min, t.foco, t.criado_em.to_rfc3339()],
        )?;
    }
    // A busca de tarefas olha o título e os títulos das subtarefas (mesma coluna: sem migração do índice).
    let texto_busca = std::iter::once(fm.titulo.as_str()).chain(fm.subtarefas.iter().map(|s| s.titulo.as_str())).collect::<Vec<_>>().join("\n");
    tx.execute("INSERT INTO tarefa_fts (id, titulo) VALUES (?1, ?2)", params![fm.id, texto_busca])?;
    Ok(())
}

/// Referências de wikilink de um corpo, no formato da tabela `ref_item`: (tipo da referência, título normalizado, título bruto).
pub(super) fn refs_do_corpo(corpo: &str) -> Vec<(&'static str, String, String)> {
    wikilink::extract_refs(corpo)
        .into_iter()
        .map(|r| (r.tipo.map_or("", |t| t.como_str()), wikilink::normalizar_titulo(&r.titulo), r.titulo))
        .collect()
}

/// Reindexa `Notas/` e `Tarefas/` do zero. Chamado no boot e sempre que o
/// watcher de arquivos (`notify`) detecta escrita relevante.
///
/// A leitura e o parse dos arquivos acontecem fora da trava do banco (numa thread bloqueante); a conexão de
/// escrita só é segurada na transação curta de gravação — e nem isso quando nada mudou desde a última aplicação.
struct Coleta {
    erros: Vec<String>,
    adiados: usize,
    notas: Vec<NotaColetada>,
    tarefas: Vec<TarefaColetada>,
    eventos: Vec<EventoColetado>,
    categorias: Vec<(String, CategoriaEvento)>,
    documentos: Vec<(String, DocumentoColetado)>,
    pastas_notas: Vec<(String, String)>,
    pastas_tarefas: Vec<(String, String)>,
    /// Resumo de tudo que a gravação usaria (conteúdo dos arquivos, pastas, espaços): igual = índice já está certo.
    digest: Vec<u8>,
}

fn coletar_tudo(notes_root: &Path) -> Coleta {
    let notes_root = notes_root.to_path_buf();

    let mut erros = Vec::new();
    let mut adiados = 0;
    let mut notas: Vec<NotaColetada> = Vec::new();
    let mut tarefas: Vec<TarefaColetada> = Vec::new();
    let mut eventos: Vec<EventoColetado> = Vec::new();
    // (espaço, categoria)
    let mut categorias: Vec<(String, CategoriaEvento)> = Vec::new();
    let mut documentos = Vec::new();
    // (espaço, pasta) — pastas vazias também entram no índice.
    let mut pastas_notas: Vec<(String, String)> = Vec::new();
    // Árvore única: todas as pastas vêm de `pastas_notas`; esta fica vazia (o formato da coleta não mudou).
    let pastas_tarefas: Vec<(String, String)> = Vec::new();
    // O espaço de um item é o do diretório onde ele mora (o front-matter acompanha).
    // Em espaço pessoal, o dono é quem dá nome à pasta (marcador `pessoal:<id>`): o `criado_por` acompanha.
    for (espaco, dir) in crate::espacos::listar(&notes_root) {
        let Ok(valor) = crate::espacos::logica(&espaco).parse::<ecos_core::types::Espaco>() else { continue };
        let dono = crate::espacos::dono(&espaco).map(str::to_string);
        // Árvore única: notas e tarefas moram juntas na raiz do espaço; o tipo vem do conteúdo.
        let (mut n, mut t) = coletar_arvore(&notes_root, &dir, TipoArquivo::Nota, true, &mut erros, &mut adiados);
        n.iter_mut().for_each(|x| {
            x.front_matter.espaco = valor.clone();
            if dono.is_some() { x.front_matter.criado_por = dono.clone(); }
        });
        notas.extend(n);
        t.iter_mut().for_each(|x| {
            x.front_matter.espaco = valor.clone();
            if dono.is_some() { x.front_matter.criado_por = dono.clone(); }
        });
        tarefas.extend(t);
        let eventos_dir = dir.join(crate::eventos_fs::DIR);
        let mut ev = coletar_eventos(&notes_root, &eventos_dir, &mut erros);
        ev.iter_mut().for_each(|x| {
            x.front_matter.espaco = valor.clone();
            if dono.is_some() { x.front_matter.criado_por = dono.clone(); }
        });
        eventos.extend(ev);
        categorias.extend(crate::eventos_fs::ler_categorias(&eventos_dir).into_iter().map(|c| (espaco.clone(), c)));
        documentos.extend(coletar_documentos(&notes_root, &dir, &mut erros).into_iter().map(|d| (espaco.clone(), d)));
        pastas_notas.extend(enumerar_pastas(&dir).into_iter().map(|p| (espaco.clone(), p)));
    }

    let digest = Sha256::digest(format!("{notas:?}|{tarefas:?}|{eventos:?}|{categorias:?}|{documentos:?}|{pastas_notas:?}|{pastas_tarefas:?}").as_bytes()).to_vec();
    Coleta { erros, adiados, notas, tarefas, eventos, categorias, documentos, pastas_notas, pastas_tarefas, digest }
}

/// Reindexa a árvore de cada espaço (notas e tarefas) e os eventos. Chamado no boot, após escritas das rotas e pelo watcher/ranking.
pub async fn reindexar_tudo(db: &IndexDb, notes_root: &Path) -> anyhow::Result<ResultadoReindex> {
    let inicio = std::time::Instant::now();
    let raiz = notes_root.to_path_buf();
    let Coleta { erros, adiados, notas, tarefas, eventos, categorias, documentos, pastas_notas, pastas_tarefas, digest } =
        tokio::task::spawn_blocking(move || coletar_tudo(&raiz)).await?;

    let total_notas = notas.len();
    let total_tarefas = tarefas.len();
    let total_eventos = eventos.len();
    let total_documentos = documentos.len();
    let resultado = |erros: Vec<String>| ResultadoReindex { notas: total_notas, tarefas: total_tarefas, eventos: total_eventos, documentos: total_documentos, erros, adiados };

    // O dono (`criado_por`) é resolvido contra a tabela `usuario`: entra no resumo. Mais uma checagem barata das
    // contagens, para o caso de alguém ter mexido nas tabelas por fora (testes, manutenção).
    let usuarios: String = db.with_read(|c| c.query_row("SELECT COALESCE(group_concat(id), '') FROM (SELECT id FROM usuario ORDER BY id)", [], |r| r.get(0))).await?;
    let mut h = Sha256::new();
    h.update(&digest);
    h.update(usuarios.as_bytes());
    let digest: [u8; 32] = h.finalize().into();
    if db.digest_aplicado() == Some(digest) {
        let esperado = (total_notas as i64, total_tarefas as i64, total_eventos as i64, total_documentos as i64);
        let atual: (i64, i64, i64, i64) = db
            .with_read(|c| c.query_row("SELECT (SELECT COUNT(*) FROM nota), (SELECT COUNT(*) FROM tarefa), (SELECT COUNT(*) FROM evento), (SELECT COUNT(*) FROM documento_cache)", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))))
            .await?;
        if atual == esperado {
            crate::observabilidade::registrar_reindex("pulado", inicio.elapsed());
            tracing::info!(ms = inicio.elapsed().as_millis() as u64, "reindex pulado (nada mudou)");
            return Ok(resultado(erros));
        }
    }

    // Links entre notas e tarefas (nos quatro sentidos), calculados fora da trava. Cada origem só enxerga
    // destinos do PRÓPRIO espaço (pessoal do criador ou a mesma equipe): nunca cruza espaço.
    let chave_espaco = |espaco: &ecos_core::types::Espaco, criado_por: &Option<String>| crate::espacos::fisica(&espaco.to_string(), criado_por.as_deref().unwrap_or(""));
    let mut candidatos: Vec<wikilink::Candidato> = Vec::with_capacity(notas.len() + tarefas.len());
    for n in &notas {
        let fm = &n.front_matter;
        candidatos.push(wikilink::Candidato { tipo: wikilink::TipoItem::Nota, id: fm.id.clone(), titulo: fm.titulo.clone(), espaco: chave_espaco(&fm.espaco, &fm.criado_por), atualizado_em: fm.atualizado_em.to_rfc3339() });
    }
    for t in &tarefas {
        let fm = &t.front_matter;
        candidatos.push(wikilink::Candidato { tipo: wikilink::TipoItem::Tarefa, id: fm.id.clone(), titulo: fm.titulo.clone(), espaco: chave_espaco(&fm.espaco, &fm.criado_por), atualizado_em: fm.atualizado_em.or(t.modificado_em).unwrap_or(fm.criado_em).to_rfc3339() });
    }
    // Por espaço, para não varrer todos os candidatos a cada link.
    let mut por_espaco: HashMap<&str, Vec<wikilink::Candidato>> = HashMap::new();
    for c in &candidatos {
        por_espaco.entry(c.espaco.as_str()).or_default().push(c.clone());
    }
    let mut links_item: Vec<(&'static str, String, &'static str, String)> = Vec::new();
    // Wikilinks sem destino (só os que uma nota resolveria: `tarefa:` explícito fica de fora).
    let mut links_quebrados: Vec<(&'static str, String, String)> = Vec::new();
    // (tipo, id, espaço, tipo da referência, título normalizado, título bruto)
    let mut refs_itens: Vec<(&'static str, String, String, &'static str, String, String)> = Vec::new();
    let origens = notas
        .iter()
        .map(|n| (wikilink::TipoItem::Nota, &n.front_matter.id, chave_espaco(&n.front_matter.espaco, &n.front_matter.criado_por), &n.body))
        .chain(tarefas.iter().map(|t| (wikilink::TipoItem::Tarefa, &t.front_matter.id, chave_espaco(&t.front_matter.espaco, &t.front_matter.criado_por), &t.body)));
    for (tipo, id, espaco, corpo) in origens {
        let vazio = Vec::new();
        let cands = por_espaco.get(espaco.as_str()).unwrap_or(&vazio);
        for (rt, rn, rb) in refs_do_corpo(corpo) {
            refs_itens.push((tipo.como_str(), id.clone(), espaco.clone(), rt, rn, rb));
        }
        for r in wikilink::extract_refs(corpo) {
            match wikilink::resolver(&r, Some(&espaco), None, Some((tipo, id.as_str())), cands) {
                Some(d) => links_item.push((tipo.como_str(), id.clone(), d.tipo.como_str(), d.id.clone())),
                // Autolink (o título é o do próprio item) não é link quebrado.
                None if cands.iter().any(|c| c.id == *id && wikilink::normalizar_titulo(&c.titulo) == wikilink::normalizar_titulo(&r.titulo)) => {}
                None if r.tipo != Some(wikilink::TipoItem::Tarefa) => links_quebrados.push((tipo.como_str(), id.clone(), r.titulo.clone())),
                None => {}
            }
        }
    }
    let links_pendentes: Vec<(String, String)> = links_item.iter().filter(|l| l.0 == "nota" && l.2 == "nota").map(|l| (l.1.clone(), l.3.clone())).collect();
    let memo = db.memo_digest();
    db.digest_invalidar();

    db.with(move |conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute("DELETE FROM links_nota", [])?;
        tx.execute("DELETE FROM link_item", [])?;
        tx.execute("DELETE FROM link_pendente", [])?;
        tx.execute("DELETE FROM ref_item", [])?;
        tx.execute("DELETE FROM nota_tag", [])?;
        tx.execute("DELETE FROM nota", [])?;
        tx.execute("DELETE FROM evento", [])?; // evento_tarefa/evento_nota caem em cascata
        tx.execute("DELETE FROM categoria_evento", [])?;
        tx.execute("DELETE FROM tarefa_tag", [])?;
        tx.execute("DELETE FROM tarefa", [])?;
        tx.execute("DELETE FROM documento_cache", [])?;
        tx.execute("DELETE FROM pasta_cache", [])?;
        tx.execute("DELETE FROM nota_fts", [])?;
        tx.execute("DELETE FROM tarefa_fts", [])?;

        // (tipo, espaço, caminho) -> contagem direta durante a leitura;
        // antes de persistir ela vira o total da pasta e de toda a subárvore.
        let mut contagem_pastas: HashMap<(&'static str, String, String), i64> = HashMap::new();
        for (espaco, pasta) in &pastas_notas {
            contagem_pastas.entry(("nota", espaco.clone(), pasta.clone())).or_insert(0);
        }
        for (espaco, pasta) in &pastas_tarefas {
            contagem_pastas.entry(("tarefa", espaco.clone(), pasta.clone())).or_insert(0);
        }

        // Links (calculados fora da trava) só entram depois de todas as notas: o destino pode vir depois da origem.
        for item in &notas {
            let fm = &item.front_matter;
            gravar_nota(&tx, item, false, None)?;

            if let Some(pasta) = &item.pasta_id {
                let chave = crate::espacos::fisica(&fm.espaco.to_string(), fm.criado_por.as_deref().unwrap_or(""));
                *contagem_pastas.entry(("nota", chave, pasta.clone())).or_insert(0) += 1;
            }
        }

        for (origem, destino) in &links_pendentes {
            tx.execute(
                "INSERT OR IGNORE INTO links_nota (nota_id_origem, nota_id_destino) VALUES (?1, ?2)",
                params![origem, destino],
            )?;
        }

        for (ot, oi, dt, di) in &links_item {
            tx.execute("INSERT OR IGNORE INTO link_item (origem_tipo, origem_id, destino_tipo, destino_id) VALUES (?1, ?2, ?3, ?4)", params![ot, oi, dt, di])?;
        }

        for (t, id, esp, rt, rn, rb) in &refs_itens {
            tx.execute("INSERT OR IGNORE INTO ref_item (origem_tipo, origem_id, espaco_chave, ref_tipo, titulo_norm, titulo_bruto) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![t, id, esp, rt, rn, rb])?;
        }

        for (ot, oi, titulo) in &links_quebrados {
            tx.execute("INSERT OR IGNORE INTO link_pendente (origem_tipo, origem_id, titulo_alvo) VALUES (?1, ?2, ?3)", params![ot, oi, titulo])?;
        }

        for (espaco, item) in &documentos {
            tx.execute(
                "INSERT INTO documento_cache (caminho, nome, tipo, tamanho_bytes, hash_conteudo, pasta, espaco) \
                 VALUES (?1, ?2, 'pdf', ?3, ?4, ?5, ?6)",
                params![item.caminho_relativo, item.nome, item.tamanho_bytes, item.hash_conteudo, item.pasta_id, espaco],
            )?;
            if let Some(pasta) = &item.pasta_id {
                *contagem_pastas.entry(("nota", espaco.clone(), pasta.clone())).or_insert(0) += 1;
            }
        }

        for item in &tarefas {
            let fm = &item.front_matter;
            gravar_tarefa(&tx, item, false)?;

            // A contagem exibida na árvore de tarefas representa somente o trabalho
            // ainda ativo; concluídas continuam disponíveis na busca/listagem geral.
            if fm.status == TarefaStatus::Pendente {
                if let Some(pasta) = &item.pasta_id {
                    let chave = crate::espacos::fisica(&fm.espaco.to_string(), fm.criado_por.as_deref().unwrap_or(""));
                    *contagem_pastas.entry(("tarefa", chave, pasta.clone())).or_insert(0) += 1;
                }
            }
        }

        for (espaco, c) in &categorias {
            tx.execute(
                "INSERT OR REPLACE INTO categoria_evento (id, espaco, nome, cor, icone) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![c.id, espaco, c.nome, c.cor, c.icone],
            )?;
        }

        for item in &eventos {
            gravar_evento(&tx, item)?;
        }

        acumular_contagens_pastas(&mut contagem_pastas);
        // Pasta única (ADR árvore única): `Notas/X` e `Tarefas/X` são a mesma pasta, com uma contagem por tipo.
        let mut por_pasta: std::collections::BTreeMap<(String, String), (i64, i64)> = std::collections::BTreeMap::new();
        for ((tipo, espaco, caminho), contagem) in contagem_pastas {
            let c = por_pasta.entry((espaco, caminho)).or_insert((0, 0));
            if tipo == "tarefa" {
                c.1 += contagem;
            } else {
                c.0 += contagem;
            }
        }
        for ((espaco, caminho), (notas, tarefas)) in por_pasta {
            let nome = caminho.rsplit('/').next().unwrap_or(&caminho).to_string();
            tx.execute(
                "INSERT INTO pasta_cache (caminho, nome, espaco, contagem_notas, contagem_tarefas) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![caminho, nome, espaco, notas, tarefas],
            )?;
        }

        tx.commit()?;
        // Dentro da trava de escrita: duas reindexações concorrentes não deixam o resumo de uma sobre os dados da outra.
        *memo.lock().unwrap_or_else(|e| e.into_inner()) = Some(digest);
        Ok(())
    })
    .await?;

    crate::observabilidade::registrar_reindex("completo", inicio.elapsed());
    tracing::info!(ms = inicio.elapsed().as_millis() as u64, "reindex completo");
    Ok(resultado(erros))
}

#[cfg(test)]
mod testes_concluida_em {
    use super::*;

    fn tarefa(id: &str, status: &str, extra: &str) -> String {
        format!("---\nid: {id}\ntitulo: T {id}\nstatus: {status}\nespaco: pessoal\ncriado_em: 2026-09-01T10:00:00Z\n{extra}---\ncorpo\n")
    }

    #[tokio::test]
    async fn indexa_concluida_em_com_fallback_pra_concluidas_antigas_e_null_pra_pendentes() {
        let raiz = std::env::temp_dir().join(format!("ecos-reindex-concluida-{}", ecos_core::new_id()));
        std::fs::create_dir_all(raiz.join("Pessoal")).unwrap();
        std::fs::create_dir_all(raiz.join("Pessoal")).unwrap();
        std::fs::write(raiz.join("Pessoal").join(".espaco"), "pessoal").unwrap();
        let escreve = |nome: &str, conteudo: String| std::fs::write(raiz.join("Pessoal").join(nome), conteudo).unwrap();
        escreve("a.md", tarefa("a", "concluida", "atualizado_em: 2026-09-19T12:00:00Z\nconcluida_em: 2026-09-19T10:00:00Z\n"));
        escreve("b.md", tarefa("b", "concluida", "atualizado_em: 2026-09-10T08:00:00Z\n"));
        escreve("c.md", tarefa("c", "pendente", "atualizado_em: 2026-09-11T08:00:00Z\nconcluida_em: 2026-09-11T09:00:00Z\n"));

        let db = IndexDb::open(&raiz.join("indice.db")).unwrap();
        reindexar_tudo(&db, &raiz).await.unwrap();

        let linhas: Vec<(String, Option<String>)> = db
            .with(|c| {
                let mut stmt = c.prepare("SELECT id, concluida_em FROM tarefa ORDER BY id")?;
                let l = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<Vec<_>, _>>()?;
                Ok(l)
            })
            .await
            .unwrap();
        let de = |s: &str| Some(chrono::DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&chrono::Utc).to_rfc3339());
        assert_eq!(linhas.len(), 3);
        assert_eq!(linhas[0], ("a".into(), de("2026-09-19T10:00:00Z"))); // valor exato do arquivo
        assert_eq!(linhas[1], ("b".into(), de("2026-09-10T08:00:00Z"))); // concluída antiga: cai pro atualizado_em
        assert_eq!(linhas[2], ("c".into(), None)); // pendente nunca indexa data de conclusão, mesmo com resíduo no arquivo

        let usa_indice: String = db
            .with(|c| c.query_row("EXPLAIN QUERY PLAN SELECT id FROM tarefa WHERE concluida_em >= '2026-09-01'", [], |r| r.get(3)))
            .await
            .unwrap();
        assert!(usa_indice.contains("idx_tarefa_concluida_em"), "plano: {usa_indice}");
        let _ = std::fs::remove_dir_all(&raiz);
    }
}

#[cfg(test)]
mod testes_arvore_unica {
    use super::*;
    use crate::db::reindex_incremental::{reindexar_itens, Mudanca};

    const TAREFA: &str = "---\nid: T1\ntitulo: Comprar\nstatus: pendente\nespaco: pessoal\ncriado_em: 2026-09-01T10:00:00Z\n---\n";
    const NOTA: &str = "---\nid: N1\ntitulo: Projeto\nespaco: pessoal\ncriado_em: 2026-09-01T10:00:00Z\natualizado_em: 2026-09-01T10:00:00Z\n---\ncorpo\n";

    async fn linhas(db: &IndexDb) -> (Vec<(String, String, Option<String>)>, Vec<(String, String, i64)>) {
        db.with(|c| {
            let mut s = c.prepare("SELECT 'nota', id, pasta_id FROM nota UNION ALL SELECT 'tarefa', id, pasta_id FROM tarefa ORDER BY 2")?;
            let itens = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<Vec<_>, _>>()?;
            let mut s = c.prepare("SELECT 'nota', caminho, contagem_notas FROM pasta_cache UNION ALL SELECT 'tarefa', caminho, contagem_tarefas FROM pasta_cache ORDER BY 1, 2")?;
            let pastas = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok((itens, pastas))
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn tipo_vem_do_conteudo_e_nao_da_arvore() {
        let raiz = std::env::temp_dir().join(format!("ecos-arvore-unica-{}", ecos_core::new_id()));
        let pessoal = raiz.join("Pessoal");
        std::fs::create_dir_all(pessoal.join("Trabalho")).unwrap();
        std::fs::create_dir_all(pessoal.join("Casa")).unwrap();
        std::fs::write(pessoal.join(".espaco"), "pessoal").unwrap();
        // Tarefa legada (sem `tipo`) dentro de Notas/ e nota com `tipo` explícito dentro de Tarefas/.
        std::fs::write(pessoal.join("Trabalho").join("Comprar.md"), TAREFA).unwrap();
        std::fs::write(pessoal.join("Casa").join("Projeto.md"), NOTA.replacen("---\n", "---\ntipo: nota\n", 1)).unwrap();
        let antes = std::fs::read_to_string(pessoal.join("Trabalho").join("Comprar.md")).unwrap();

        let db = IndexDb::open(&raiz.join("indice.db")).unwrap();
        let r = reindexar_tudo(&db, &raiz).await.unwrap();
        assert!(r.erros.is_empty(), "{:?}", r.erros);
        let (itens, pastas) = linhas(&db).await;
        assert_eq!(itens, vec![("nota".into(), "N1".into(), Some("Casa".into())), ("tarefa".into(), "T1".into(), Some("Trabalho".into()))]);
        assert!(pastas.contains(&("tarefa".into(), "Trabalho".into(), 1)), "{pastas:?}");
        assert!(pastas.contains(&("nota".into(), "Casa".into(), 1)), "{pastas:?}");
        // Pasta única: cada pasta aparece uma vez, com as duas contagens.
        assert!(pastas.contains(&("nota".into(), "Trabalho".into(), 0)) && pastas.contains(&("tarefa".into(), "Casa".into(), 0)), "{pastas:?}");
        // Ler não regrava: a tarefa em Notas/ não foi "adotada" como nota.
        assert_eq!(std::fs::read_to_string(pessoal.join("Trabalho").join("Comprar.md")).unwrap(), antes);

        // Incremental: o mesmo arquivo vira tarefa no lugar — a linha de nota some, igual à reconstrução.
        let rel = "Pessoal/Casa/Projeto.md";
        std::fs::write(raiz.join(rel), TAREFA.replace("T1", "N1").replacen("---\n", "---\ntipo: tarefa\n", 1)).unwrap();
        reindexar_itens(&db, &raiz, &[Mudanca::Escrito(rel.into())]).await.unwrap();
        let incremental = linhas(&db).await;
        let db_zero = IndexDb::open(&raiz.join("zero.db")).unwrap();
        reindexar_tudo(&db_zero, &raiz).await.unwrap();
        assert_eq!(incremental, linhas(&db_zero).await);
        assert!(incremental.0.iter().all(|(t, _, _)| t == "tarefa"), "{:?}", incremental.0);
        let _ = std::fs::remove_dir_all(&raiz);
    }
}
