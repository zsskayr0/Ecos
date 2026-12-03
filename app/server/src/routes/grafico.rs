//! Gráfico de conexões do Ecos (estilo Obsidian): notas, tarefas, eventos e tags como nós;
//! wikilinks, vínculos de evento e tags como arestas. Tudo vem do índice derivado e passa pelo
//! mesmo filtro de visibilidade das listagens — nunca aparece nó ou aresta de item que a pessoa
//! não enxerga.

use axum::extract::{Query, State};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use crate::error::{AppError, AppResult};
use crate::espacos::{visivel_item_sql, visivel_sql};
use crate::middleware::auth_guard::UsuarioAutenticado;
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct NoGrafico {
    pub id: String,
    /// `nota` | `tarefa` | `evento` | `tag` | `arquivo` (só com `incluir_arquivos`)
    pub tipo: &'static str,
    pub titulo: String,
    pub espaco: Option<String>,
    /// Só tarefas: `pendente` | `concluida`.
    pub status: Option<String>,
    /// Caminho relativo do item, usado para agrupar constelações e sistemas. Para `arquivo`, relativo ao espaço.
    pub caminho: Option<String>,
    /// Só `arquivo`: pasta lógica onde o cartão aparece (a do item dono, para anexos).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pasta: Option<String>,
    pub atualizado_em: Option<String>,
    /// Tamanho do arquivo em bytes; determina o tamanho visual do planeta.
    pub tamanho: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct ArestaGrafico {
    pub origem: String,
    pub destino: String,
    /// `wikilink` | `evento_nota` | `evento_tarefa` | `tag` | `anexo` (só com `incluir_arquivos`)
    pub tipo: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Grafico {
    pub nos: Vec<NoGrafico>,
    pub arestas: Vec<ArestaGrafico>,
    /// `true` quando `limite` cortou itens (os mais recentes ficam).
    pub truncado: bool,
}

/// Parâmetros opcionais de escala. Sem nenhum, o contrato é o de sempre: tudo o que a pessoa enxerga.
/// Medido com 5 mil notas + 5 mil tarefas + 20 mil links: ~11 ms e ~1,6 MB (release), ~86 ms (debug).
#[derive(Debug, Default, Deserialize)]
pub struct Parametros {
    /// Máximo de itens (notas, tarefas e eventos somados; tags não contam), dos mais recentemente atualizados.
    pub limite: Option<usize>,
    /// Só itens deste espaço (`pessoal` ou `equipe:<id>`), sempre dentro do que a pessoa enxerga.
    pub espaco: Option<String>,
    /// `false` omite tarefas concluídas. Padrão: incluir.
    pub incluir_concluidas: Option<bool>,
    /// Canvas: inclui os arquivos da árvore (não nota/tarefa) como nós `arquivo`, com anexos e links. Padrão: não.
    pub incluir_arquivos: Option<bool>,
}

fn id_tag(tag: &str) -> String {
    format!("tag:{tag}")
}

pub async fn obter(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Query(par): Query<Parametros>) -> AppResult<Json<Grafico>> {
    let uid = usuario.0.clone();
    let raiz_notas = state.config.notes_root.clone();
    let com_arquivos = par.incluir_arquivos == Some(true);
    let espaco_pedido = par.espaco.clone();
    // Canvas (`incluir_arquivos`): o tamanho só aparece nos cartões de arquivo, que já o trazem da varredura — pular o
    // `stat` de cada nota/tarefa, que no Docker do Windows custa uma ida ao disco por item.
    let raiz_tamanhos = if com_arquivos { None } else { Some(raiz_notas) };
    let mut grafico = state.db.with_read(move |conn| montar(conn, &uid, &par, raiz_tamanhos.as_deref())).await?;
    if com_arquivos {
        incluir_arquivos(&state, &usuario.0, espaco_pedido.as_deref(), &mut grafico).await?;
    }
    Ok(Json(grafico))
}

/// Nós e arestas de tudo o que a pessoa enxerga, direto do índice. `raiz_notas` = calcular o tamanho de cada arquivo.
fn montar(conn: &rusqlite::Connection, uid: &str, par: &Parametros, raiz_notas: Option<&std::path::Path>) -> rusqlite::Result<Grafico> {
    let vis_n = visivel_item_sql("n", &uid);
    let vis_t = visivel_item_sql("t", &uid);
    let vis_e = visivel_sql("e", &uid);
    let mut nos: Vec<NoGrafico> = Vec::new();
    let mut arestas: Vec<ArestaGrafico> = Vec::new();
    let mut ids: HashSet<String> = HashSet::new();
    let mut tags: HashSet<String> = HashSet::new();
    let mut truncado = false;
    let mut restante = par.limite.unwrap_or(usize::MAX);
    let espaco = par.espaco.clone();
    let sem_concluidas = par.incluir_concluidas == Some(false);
    let filtro_espaco = |alias: &str| if espaco.is_some() { format!(" AND {alias}.espaco = ?1") } else { String::new() };
    let args = || -> Vec<String> { espaco.iter().cloned().collect() };
    let teto = |restante: usize| if restante == usize::MAX { -1i64 } else { restante.saturating_add(1).min(i64::MAX as usize) as i64 };

    // Tamanho vem do índice (`tamanho_bytes`, gravado no reindex). O `stat` no disco das notas (lento no Docker do
    // Windows) só sobra para item ainda sem a coluna, e só quando pedido (`raiz_notas`).
    let tamanho_arquivo = |indice: Option<i64>, caminho: &str| indice.map(|t| t.max(0) as u64).or_else(|| raiz_notas.and_then(|r| std::fs::metadata(r.join(caminho)).ok().map(|m| m.len())));
    let mut stmt = conn.prepare(&format!("SELECT n.id, n.titulo, n.espaco, n.caminho_arquivo, n.atualizado_em, n.tamanho_bytes FROM nota n WHERE {vis_n}{} ORDER BY n.atualizado_em DESC LIMIT {}", filtro_espaco("n"), teto(restante)))?;
    for (i, linha) in stmt.query_map(rusqlite::params_from_iter(args()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, Option<i64>>(5)?)))?.enumerate() {
        let (id, titulo, espaco, caminho, atualizado_em, tam) = linha?;
        if i >= restante {
            truncado = true;
            break;
        }
        ids.insert(id.clone());
        nos.push(NoGrafico { pasta: None, id, tipo: "nota", titulo, espaco: Some(espaco), status: None, tamanho: tamanho_arquivo(tam, &caminho), caminho: Some(caminho), atualizado_em: Some(atualizado_em) });
    }

    restante = restante.saturating_sub(nos.len());
    let extra_t = if sem_concluidas { " AND t.status <> 'concluida'" } else { "" };
    let mut stmt = conn.prepare(&format!("SELECT t.id, t.titulo, t.espaco, t.status, t.caminho_arquivo, t.atualizado_em, t.tamanho_bytes FROM tarefa t WHERE {vis_t}{extra_t}{} ORDER BY t.atualizado_em DESC LIMIT {}", filtro_espaco("t"), teto(restante)))?;
    let antes = nos.len();
    for (i, linha) in stmt.query_map(rusqlite::params_from_iter(args()), |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, Option<String>>(5)?, r.get::<_, Option<i64>>(6)?))
    })?.enumerate() {
        let (id, titulo, espaco, status, caminho, atualizado_em, tam) = linha?;
        if i >= restante {
            truncado = true;
            break;
        }
        ids.insert(id.clone());
        nos.push(NoGrafico { pasta: None, id, tipo: "tarefa", titulo, espaco: Some(espaco), status: Some(status), tamanho: tamanho_arquivo(tam, &caminho), caminho: Some(caminho), atualizado_em });
    }

    restante = restante.saturating_sub(nos.len() - antes);
    let mut stmt = conn.prepare(&format!("SELECT e.id, e.titulo, e.espaco, e.caminho_arquivo, e.atualizado_em, e.tamanho_bytes FROM evento e WHERE {vis_e}{} ORDER BY e.atualizado_em DESC LIMIT {}", filtro_espaco("e"), teto(restante)))?;
    for (i, linha) in stmt.query_map(rusqlite::params_from_iter(args()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, Option<i64>>(5)?)))?.enumerate() {
        let (id, titulo, espaco, caminho, atualizado_em, tam) = linha?;
        if i >= restante {
            truncado = true;
            break;
        }
        ids.insert(id.clone());
        nos.push(NoGrafico { pasta: None, id, tipo: "evento", titulo, espaco: Some(espaco), status: None, tamanho: tamanho_arquivo(tam, &caminho), caminho: Some(caminho), atualizado_em: Some(atualizado_em) });
    }

    // Arestas só entre nós visíveis: o JOIN com os ids já filtrados acima é o que impede vazamento.
    let mut stmt = conn.prepare("SELECT origem_id, destino_id FROM link_item")?;
    for linha in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (origem, destino) = linha?;
        if origem != destino && ids.contains(&origem) && ids.contains(&destino) {
            arestas.push(ArestaGrafico { origem, destino, tipo: "wikilink" });
        }
    }

    let mut stmt = conn.prepare("SELECT evento_id, nota_id FROM evento_nota")?;
    for linha in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (origem, destino) = linha?;
        if ids.contains(&origem) && ids.contains(&destino) {
            arestas.push(ArestaGrafico { origem, destino, tipo: "evento_nota" });
        }
    }

    let mut stmt = conn.prepare("SELECT evento_id, tarefa_id FROM evento_tarefa")?;
    for linha in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (origem, destino) = linha?;
        if ids.contains(&origem) && ids.contains(&destino) {
            arestas.push(ArestaGrafico { origem, destino, tipo: "evento_tarefa" });
        }
    }

    for (tabela, coluna) in [("nota_tag", "nota_id"), ("tarefa_tag", "tarefa_id")] {
        let mut stmt = conn.prepare(&format!("SELECT {coluna}, tag FROM {tabela}"))?;
        for linha in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (item, tag) = linha?;
            if ids.contains(&item) {
                tags.insert(tag.clone());
                arestas.push(ArestaGrafico { origem: item, destino: id_tag(&tag), tipo: "tag" });
            }
        }
    }

    let mut tags: Vec<String> = tags.into_iter().collect();
    tags.sort();
    for tag in tags {
        nos.push(NoGrafico { pasta: None, id: id_tag(&tag), tipo: "tag", titulo: format!("#{tag}"), espaco: None, status: None, caminho: None, atualizado_em: None, tamanho: None });
    }

    Ok(Grafico { nos, arestas, truncado })
}

#[derive(Debug, Deserialize)]
pub struct ParametrosVizinhanca {
    pub id: String,
    /// Passos a partir do item (1 a 3). Padrão: 1.
    pub profundidade: Option<usize>,
    /// `false` não atravessa tags. Padrão: atravessa.
    pub tags: Option<bool>,
}

/// `GET /grafico/vizinhanca`: só o item e o que está a até `profundidade` passos dele (mini gráfico das notas).
/// Mesma regra de `vizinhancaLocal` do cliente, mas sem mandar o grafo inteiro nem tocar no disco.
pub async fn vizinhanca(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Query(par): Query<ParametrosVizinhanca>) -> AppResult<Json<Grafico>> {
    let uid = usuario.0.clone();
    let grafico = state.db.with_read(move |conn| montar(conn, &uid, &Parametros::default(), None)).await?;
    Ok(Json(recortar(grafico, &par.id, par.profundidade.unwrap_or(1).clamp(1, 3), par.tags.unwrap_or(true))))
}

/// Busca em largura a partir de `raiz`, sem direção nas arestas. Tags só entram (e só servem de ponte) com `tags`.
fn recortar(g: Grafico, raiz: &str, profundidade: usize, tags: bool) -> Grafico {
    use std::collections::{HashMap, VecDeque};
    let tipo: HashMap<&str, &str> = g.nos.iter().map(|n| (n.id.as_str(), n.tipo)).collect();
    if !tipo.contains_key(raiz) {
        return Grafico { nos: Vec::new(), arestas: Vec::new(), truncado: false };
    }
    let mut vizinhos: HashMap<&str, Vec<&str>> = HashMap::new();
    for a in &g.arestas {
        if !tipo.contains_key(a.origem.as_str()) || !tipo.contains_key(a.destino.as_str()) {
            continue;
        }
        vizinhos.entry(a.origem.as_str()).or_default().push(a.destino.as_str());
        vizinhos.entry(a.destino.as_str()).or_default().push(a.origem.as_str());
    }
    let mut dist: HashMap<&str, usize> = HashMap::from([(raiz, 0)]);
    let mut fila = VecDeque::from([raiz]);
    while let Some(atual) = fila.pop_front() {
        let d = dist[atual];
        if d >= profundidade {
            continue;
        }
        for &v in vizinhos.get(atual).map(Vec::as_slice).unwrap_or(&[]) {
            if dist.contains_key(v) || (!tags && tipo.get(v) == Some(&"tag")) {
                continue;
            }
            dist.insert(v, d + 1);
            fila.push_back(v);
        }
    }
    let manter: HashSet<String> = dist.keys().map(|k| k.to_string()).collect();
    Grafico {
        nos: g.nos.into_iter().filter(|n| manter.contains(&n.id)).collect(),
        arestas: g.arestas.into_iter().filter(|a| manter.contains(&a.origem) && manter.contains(&a.destino)).collect(),
        truncado: false,
    }
}

// ------------------------------------------------------------------------------------------- arquivos (Canvas)

/// Teto de arquivos por resposta: a árvore pode ter milhares de fotos; o Canvas não precisa de todas de uma vez.
const MAX_ARQUIVOS: usize = 4000;
const MAX_PROFUNDIDADE: usize = 16;

#[derive(Clone)]
struct ArquivoArvore {
    /// Caminho lógico dentro do espaço (`Pasta/arquivo.pdf`, `Pasta/_anexos/<id>/foto.png`).
    caminho: String,
    nome: String,
    /// Pasta onde o cartão aparece (a do `.md` dono, para anexos).
    pasta: String,
    tamanho: u64,
    modificado: Option<String>,
    /// Id da nota/tarefa dona, quando o arquivo é anexo (`_anexos/<id>/`).
    anexo_de: Option<String>,
}

fn juntar(pasta: &str, nome: &str) -> String {
    if pasta.is_empty() { nome.to_string() } else { format!("{pasta}/{nome}") }
}

/// Quanto tempo uma varredura da árvore vale. O Canvas pede `/grafico?incluir_arquivos` a cada mudança em qualquer
/// item; cada varredura é um `read_dir` + `metadata` por arquivo do espaço, segundos no Docker do Windows. Um arquivo
/// novo jogado na pasta por fora aparece no Canvas em até este tempo.
const VALIDADE_VARREDURA: std::time::Duration = std::time::Duration::from_secs(15);

type ChaveVarredura = (std::path::PathBuf, Vec<String>, usize);
static CACHE_VARREDURA: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<ChaveVarredura, (std::time::Instant, Vec<ArquivoArvore>)>>> =
    std::sync::LazyLock::new(Default::default);

/// `varrer` com cache curto por (pasta, pastas fechadas, teto restante).
fn varrer_com_cache(raiz: &std::path::Path, fechadas: &[String], restante: &mut usize) -> Vec<ArquivoArvore> {
    let chave: ChaveVarredura = (raiz.to_path_buf(), fechadas.to_vec(), *restante);
    if let Ok(cache) = CACHE_VARREDURA.lock() {
        if let Some((quando, arquivos)) = cache.get(&chave) {
            if quando.elapsed() < VALIDADE_VARREDURA {
                *restante = restante.saturating_sub(arquivos.len());
                return arquivos.clone();
            }
        }
    }
    let arquivos = varrer(raiz, fechadas, restante);
    if let Ok(mut cache) = CACHE_VARREDURA.lock() {
        cache.retain(|_, (quando, _)| quando.elapsed() < VALIDADE_VARREDURA);
        cache.insert(chave, (std::time::Instant::now(), arquivos.clone()));
    }
    arquivos
}

/// Arquivos do espaço a partir da lista que o vigia de arquivos já montou (`jobs::watch`), sem tocar no disco. Aplica
/// o que a varredura própria aplicaria: pastas fechadas, profundidade máxima e o teto `restante`.
fn da_lista_do_vigia(soltos: Vec<crate::jobs::watch::ArquivoSolto>, fechadas: &[String], restante: &mut usize) -> Vec<ArquivoArvore> {
    let data = |t: std::time::SystemTime| Some(chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    let mut soltos = soltos;
    soltos.sort_by(|a, b| a.rel.cmp(&b.rel));
    let mut out = Vec::new();
    for a in soltos {
        if *restante == 0 {
            break;
        }
        let partes: Vec<&str> = a.rel.split('/').collect();
        let (pasta, anexo_de) = match partes.iter().position(|p| *p == "_anexos") {
            Some(i) => (partes[..i].join("/"), Some(partes[i + 1].to_string())),
            None => (partes[..partes.len() - 1].join("/"), None),
        };
        let profundidade = if pasta.is_empty() { 0 } else { pasta.split('/').count() };
        let fechada = fechadas.iter().any(|f| pasta == *f || pasta.starts_with(&format!("{f}/")));
        if fechada || profundidade > MAX_PROFUNDIDADE {
            continue;
        }
        *restante -= 1;
        let nome = partes[partes.len() - 1].to_string();
        out.push(ArquivoArvore { caminho: a.rel, nome, pasta, tamanho: a.tamanho, modificado: data(a.modificado), anexo_de });
    }
    out
}

/// Varre a árvore do espaço: arquivos que não são `.md` (nota/tarefa) nem internos; `_anexos/<id>/` vira anexo do item.
/// Pastas trancadas e fechadas (`fechadas`, caminhos lógicos) ficam de fora inteiras.
fn varrer(raiz: &std::path::Path, fechadas: &[String], restante: &mut usize) -> Vec<ArquivoArvore> {
    let mut out = Vec::new();
    let mut pilha: Vec<(std::path::PathBuf, String, usize)> = vec![(raiz.to_path_buf(), String::new(), 0)];
    let meta = |m: &std::fs::Metadata| m.modified().ok().map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    while let Some((dir, logico, prof)) = pilha.pop() {
        let Ok(entradas) = std::fs::read_dir(&dir) else { continue };
        let mut entradas: Vec<_> = entradas.flatten().collect();
        entradas.sort_by_key(|e| e.file_name());
        for e in entradas {
            if *restante == 0 {
                return out;
            }
            let nome = e.file_name().to_string_lossy().to_string();
            let Ok(m) = e.metadata() else { continue };
            if nome == "_anexos" && m.is_dir() {
                // `_anexos/<id>/<arquivo>`: anexos do item <id>, mostrados na pasta do item.
                let Ok(donos) = std::fs::read_dir(e.path()) else { continue };
                for dono in donos.flatten() {
                    let id = dono.file_name().to_string_lossy().to_string();
                    let Ok(arqs) = std::fs::read_dir(dono.path()) else { continue };
                    for a in arqs.flatten() {
                        let nome_a = a.file_name().to_string_lossy().to_string();
                        let Ok(ma) = a.metadata() else { continue };
                        if !ma.is_file() || nome_a.starts_with('.') || *restante == 0 {
                            continue;
                        }
                        *restante -= 1;
                        out.push(ArquivoArvore { caminho: juntar(&juntar(&juntar(&logico, "_anexos"), &id), &nome_a), nome: nome_a, pasta: logico.clone(), tamanho: ma.len(), modificado: meta(&ma), anexo_de: Some(id.clone()) });
                    }
                }
                continue;
            }
            if crate::espacos::nome_interno(&nome) || nome.ends_with(".ecos-tmp") {
                continue;
            }
            let caminho = juntar(&logico, &nome);
            if m.is_dir() {
                let fechada = fechadas.iter().any(|f| caminho == *f || caminho.starts_with(&format!("{f}/")));
                if !fechada && prof < MAX_PROFUNDIDADE {
                    pilha.push((e.path(), caminho, prof + 1));
                }
            } else if m.is_file() && !nome.to_ascii_lowercase().ends_with(".md") {
                *restante -= 1;
                out.push(ArquivoArvore { caminho, nome, pasta: logico.clone(), tamanho: m.len(), modificado: meta(&m), anexo_de: None });
            }
        }
    }
    out
}

pub fn id_arquivo(espaco: &str, caminho: &str) -> String {
    format!("arq:{espaco}|{caminho}")
}

/// Acrescenta ao gráfico os arquivos dos espaços que aparecem nele (ou do pedido), com arestas `anexo` (item → anexo) e
/// `wikilink` quando o corpo cita o arquivo por `[[caminho]]` ou `[[nome]]` (resolvido aqui, sem mexer no índice).
async fn incluir_arquivos(state: &AppState, uid: &str, espaco_pedido: Option<&str>, g: &mut Grafico) -> AppResult<()> {
    let mut espacos: Vec<String> = match espaco_pedido {
        Some(e) => vec![e.to_string()],
        None => {
            let mut v: Vec<String> = g.nos.iter().filter_map(|n| n.espaco.clone()).collect();
            v.push("pessoal".into());
            v.sort();
            v.dedup();
            v
        }
    };
    espacos.retain(|e| e == "pessoal" || e.starts_with("equipe:"));
    let fechadas = crate::routes::seguro::raizes_fechadas(state, uid).await?;
    let notes_root = state.config.notes_root.clone();
    let uid_s = uid.to_string();
    let espacos_c = espacos.clone();
    let por_espaco = tokio::task::spawn_blocking(move || {
        let mut restante = MAX_ARQUIVOS;
        espacos_c
            .into_iter()
            .filter_map(|e| {
                let dir = crate::espacos::dir_existente(&notes_root, &crate::espacos::fisica(&e, &uid_s))?;
                let f: &[String] = if e == "pessoal" { &fechadas } else { &[] };
                // A lista do vigia vem pronta (sem disco); sem ela (boot, `notify` nativo), a varredura própria.
                let arquivos = match crate::jobs::watch::arquivos_soltos(&dir) {
                    Some(soltos) => da_lista_do_vigia(soltos, f, &mut restante),
                    None => varrer_com_cache(&dir, f, &mut restante),
                };
                Some((e.clone(), arquivos))
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| AppError::new(ecos_core::ErrorCode::InternalError))?;

    let ids: HashSet<String> = g.nos.iter().map(|n| n.id.clone()).collect();
    // (espaço físico, título normalizado) → id do nó de arquivo; nome solto só vale se for único no espaço.
    let mut por_titulo: std::collections::HashMap<(String, String), Option<String>> = std::collections::HashMap::new();
    for (espaco, arquivos) in &por_espaco {
        let fisica = crate::espacos::fisica(espaco, uid);
        for a in arquivos {
            let id = id_arquivo(espaco, &a.caminho);
            if let Some(dono) = &a.anexo_de {
                if ids.contains(dono) {
                    g.arestas.push(ArestaGrafico { origem: dono.clone(), destino: id.clone(), tipo: "anexo" });
                }
            }
            por_titulo.insert((fisica.clone(), ecos_core::wikilink::normalizar_titulo(&a.caminho)), Some(id.clone()));
            por_titulo
                .entry((fisica.clone(), ecos_core::wikilink::normalizar_titulo(&a.nome)))
                .and_modify(|v| { if v.as_deref() != Some(id.as_str()) { *v = None; } })
                .or_insert(Some(id.clone()));
            g.nos.push(NoGrafico {
                id,
                tipo: "arquivo",
                titulo: a.nome.clone(),
                espaco: Some(espaco.clone()),
                status: None,
                caminho: Some(a.caminho.clone()),
                pasta: Some(a.pasta.clone()),
                atualizado_em: a.modificado.clone(),
                tamanho: Some(a.tamanho),
            });
        }
    }
    if por_titulo.is_empty() {
        return Ok(());
    }
    let refs = state
        .db
        .with_read(|conn| {
            let mut stmt = conn.prepare("SELECT origem_id, espaco_chave, titulo_norm FROM ref_item WHERE ref_tipo = ''")?;
            let v = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .await?;
    let mut vistas = HashSet::new();
    for (origem, espaco, titulo) in refs {
        if !ids.contains(&origem) {
            continue;
        }
        if let Some(Some(destino)) = por_titulo.get(&(espaco, titulo)) {
            if vistas.insert((origem.clone(), destino.clone())) {
                g.arestas.push(ArestaGrafico { origem, destino: destino.clone(), tipo: "wikilink" });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod testes_vizinhanca {
    use super::*;

    fn no(id: &str, tipo: &'static str) -> NoGrafico {
        NoGrafico { id: id.into(), tipo, titulo: id.into(), espaco: None, status: None, caminho: None, pasta: None, atualizado_em: None, tamanho: None }
    }
    fn aresta(o: &str, d: &str, tipo: &'static str) -> ArestaGrafico {
        ArestaGrafico { origem: o.into(), destino: d.into(), tipo }
    }
    /// a — b — c (wikilinks); a — #t — d (tag); e solto.
    fn grafo() -> Grafico {
        Grafico {
            nos: vec![no("a", "nota"), no("b", "nota"), no("c", "tarefa"), no("d", "nota"), no("e", "nota"), no("tag:t", "tag")],
            arestas: vec![aresta("a", "b", "wikilink"), aresta("c", "b", "wikilink"), aresta("a", "tag:t", "tag"), aresta("d", "tag:t", "tag")],
            truncado: false,
        }
    }
    fn ids(g: &Grafico) -> Vec<String> {
        let mut v: Vec<String> = g.nos.iter().map(|n| n.id.clone()).collect();
        v.sort();
        v
    }

    #[test]
    fn um_passo_traz_vizinhos_diretos_e_a_tag() {
        assert_eq!(ids(&recortar(grafo(), "a", 1, true)), ["a", "b", "tag:t"]);
    }

    #[test]
    fn dois_passos_atravessam_links_e_tags_nos_dois_sentidos() {
        let g = recortar(grafo(), "a", 2, true);
        assert_eq!(ids(&g), ["a", "b", "c", "d", "tag:t"]);
        assert_eq!(g.arestas.len(), 4);
    }

    #[test]
    fn sem_tags_a_tag_nao_entra_nem_serve_de_ponte() {
        assert_eq!(ids(&recortar(grafo(), "a", 3, false)), ["a", "b", "c"]);
    }

    #[test]
    fn item_que_nao_aparece_no_grafo_devolve_vazio() {
        assert!(recortar(grafo(), "zzz", 2, true).nos.is_empty());
    }
}

#[cfg(test)]
mod testes_arquivos {
    use super::*;

    /// Árvore com tudo o que a varredura trata de um jeito especial: `.md` (fica de fora), interno (`.ecos_app`,
    /// `.ecos-tmp`, `.oculto`), anexos válidos e fora do formato, pasta fechada e subpastas.
    fn arvore() -> std::path::PathBuf {
        let raiz = std::env::temp_dir().join(format!("ecos-canvas-arquivos-{}-{}", std::process::id(), ulid::Ulid::new()));
        let esp = raiz.join("Dono");
        let criar = |rel: &str, conteudo: &str| {
            let p = esp.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, conteudo).unwrap();
        };
        criar(crate::espacos::MARCADOR, "pessoal:u1");
        criar("nota.md", "# n");
        criar("foto.png", "png");
        criar("Projeto/plano.pdf", "pdf pdf");
        criar("Projeto/Sub/planilha.xlsx", "x");
        criar("Projeto/_anexos/01ABC/recibo.jpg", "jpg!");
        criar("Projeto/_anexos/01ABC/fundo/demais.txt", "fora do formato");
        criar("Projeto/_anexos/solto.txt", "fora do formato");
        criar("Projeto/.oculto/x.png", "oculto");
        criar("Projeto/rascunho.ecos-tmp", "tmp");
        criar("Trancada/segredo.pdf", "s");
        criar(".ecos_app/Media/img.png", "m");
        criar(".ecos_app/Eventos/e.md", "e");
        raiz
    }

    fn resumo(v: &[ArquivoArvore]) -> Vec<(String, String, String, u64, Option<String>)> {
        let mut r: Vec<_> = v.iter().map(|a| (a.caminho.clone(), a.nome.clone(), a.pasta.clone(), a.tamanho, a.anexo_de.clone())).collect();
        r.sort();
        r
    }

    #[test]
    fn lista_do_vigia_da_o_mesmo_que_a_varredura_propria() {
        let raiz = arvore();
        let esp = raiz.join("Dono");
        let fechadas = vec!["Trancada".to_string()];
        let mut restante = MAX_ARQUIVOS;
        let propria = varrer(&esp, &fechadas, &mut restante);
        let mapa = crate::jobs::watch::soltos_para_teste(&raiz);
        let mut restante2 = MAX_ARQUIVOS;
        let do_vigia = da_lista_do_vigia(mapa.get(&esp).cloned().unwrap_or_default(), &fechadas, &mut restante2);
        let _ = std::fs::remove_dir_all(&raiz);
        assert_eq!(resumo(&do_vigia), resumo(&propria));
        assert_eq!(restante, restante2);
        let caminhos: Vec<String> = resumo(&do_vigia).into_iter().map(|r| r.0).collect();
        assert_eq!(caminhos, ["Projeto/Sub/planilha.xlsx", "Projeto/_anexos/01ABC/recibo.jpg", "Projeto/plano.pdf", "foto.png"]);
    }

    #[test]
    fn teto_de_arquivos_vale_para_a_lista_do_vigia() {
        let raiz = arvore();
        let mapa = crate::jobs::watch::soltos_para_teste(&raiz);
        let mut restante = 2;
        let v = da_lista_do_vigia(mapa.get(&raiz.join("Dono")).cloned().unwrap_or_default(), &[], &mut restante);
        let _ = std::fs::remove_dir_all(&raiz);
        assert_eq!(v.len(), 2);
        assert_eq!(restante, 0);
    }
}
