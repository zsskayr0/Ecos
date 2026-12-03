//! Notas (seção 11.4) — Captura local-first: o arquivo `.md` é a fonte de
//! verdade (seção 1.1), o índice (`nota`) é só cache de leitura. Toda
//! escrita aqui grava o arquivo primeiro e depois reindexa, nunca o
//! contrário.

use axum::extract::{Multipart, Path, Query, State};
use axum::{Extension, Json};
use chrono::Utc;
use ecos_core::types::{Espaco, NotaFrontMatter, NotaModo};
use ecos_core::{frontmatter, naming, new_id, ErrorCode};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

use crate::db::reindex_incremental::{reindexar_itens, relativo, Mudanca};
use crate::error::{AppError, AppResult, CampoInvalido};
use crate::middleware::auth_guard::UsuarioAutenticado;
use crate::routes::anexos_comuns::mime_por_extensao;
use crate::routes::nota_versoes as nv;
use crate::routes::pagination::{codificar, decodificar, limite_efetivo, Pagina};
use crate::state::AppState;

fn absoluto(state: &AppState, caminho_relativo: &str) -> PathBuf {
    state.config.notes_root.join(caminho_relativo)
}

#[derive(Debug, Serialize)]
pub struct NotaResumo {
    pub id: String,
    pub corpo: String,
    pub titulo: String,
    pub modo: String,
    pub pasta: Option<String>,
    pub espaco: String,
    pub criado_em: String,
    pub atualizado_em: String,
    pub ultima_revisao_em: Option<String>,
    pub tags: Vec<String>,
    #[serde(default)]
    pub criado_por: Option<String>,
    #[serde(default)]
    pub criado_por_nome: Option<String>,
    /// Guardada (arquivada): as vistas mostram esmaecida, igual à tarefa arquivada.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub arquivada: bool,
}

#[derive(Debug, Deserialize)]
pub struct ListarQuery {
    pub pasta: Option<String>,
    #[serde(default)]
    pub todas_as_pastas: bool,
    pub espaco: Option<String>,
    pub tag: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

pub async fn listar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Query(q): Query<ListarQuery>) -> AppResult<Json<Pagina<NotaResumo>>> {
    let visivel = crate::espacos::visivel_item_sql("n", &usuario.0);
    let limite = limite_efetivo(q.limit);
    let cursor = q.cursor.as_deref().and_then(decodificar);

    #[allow(clippy::type_complexity)]
    let linhas: Vec<(String, String, String, Option<String>, String, String, String, Option<String>, Option<String>, Option<String>, String)> = state
        .db
        .with_read(move |conn| {
            let mut sql = String::from(
                "SELECT n.id, n.titulo, n.modo, n.pasta_id, n.espaco, n.criado_em, n.atualizado_em, n.ultima_revisao_em, \
                 n.criado_por, u.nome_usuario, '' \
                 FROM nota n LEFT JOIN usuario u ON u.id = n.criado_por",
            );
            let mut condicoes: Vec<String> = vec![visivel.clone()];
            let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

            if let Some(tag) = &q.tag {
                sql.push_str(" JOIN nota_tag nt ON nt.nota_id = n.id");
                condicoes.push("nt.tag = ?".into());
                params.push(Box::new(ecos_core::tags::canonica(tag).unwrap_or_else(|| tag.clone())));
            }
            if let Some(pasta) = &q.pasta {
                condicoes.push("n.pasta_id = ?".into());
                params.push(Box::new(pasta.clone()));
            } else if !q.todas_as_pastas {
                condicoes.push("n.pasta_id IS NULL".into());
            }
            if let Some(espaco) = &q.espaco {
                condicoes.push("n.espaco = ?".into());
                params.push(Box::new(espaco.clone()));
            }
            if let Some(c) = &cursor {
                condicoes.push("(n.atualizado_em, n.id) < (?, ?)".into());
                params.push(Box::new(c.valor_ordenacao.clone()));
                params.push(Box::new(c.id.clone()));
            }
            if !condicoes.is_empty() {
                sql.push_str(" WHERE ");
                sql.push_str(&condicoes.join(" AND "));
            }
            sql.push_str(" ORDER BY n.atualizado_em DESC, n.id DESC LIMIT ?");
            params.push(Box::new(limite + 1));

            let mut stmt = conn.prepare(&sql)?;
            let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
            let linhas = stmt
                .query_map(param_refs.as_slice(), |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            // `nota_fts.id` é UNINDEXED: juntar por ele varre o FTS inteiro por linha (quadrático). O corpo
            // é lido numa única passada, só dos ids da página.
            let mut linhas: Vec<(String, String, String, Option<String>, String, String, String, Option<String>, Option<String>, Option<String>, String)> = linhas;
            let corpos = crate::routes::nota_corpos::ler(conn, linhas.iter().take(limite as usize).map(|l| l.0.as_str()))?;
            for l in linhas.iter_mut() {
                if let Some(c) = corpos.get(&l.0) { l.10 = c.clone(); }
            }
            Ok(linhas)
        })
        .await?;

    let tem_mais = linhas.len() as i64 > limite;
    let visiveis = if tem_mais { &linhas[..limite as usize] } else { &linhas[..] };

    // Uma única consulta para as tags evita N+1 queries (e N aquisições do
    // mutex SQLite) ao abrir uma pasta com muitas notas.
    let ids: Vec<String> = visiveis.iter().map(|(id, ..)| id.clone()).collect();
    let ids_arquivo = ids.clone();
    let arquivadas: std::collections::HashSet<String> = if ids_arquivo.is_empty() {
        Default::default()
    } else {
        state
            .db
            .with_read(move |conn| {
                let marcadores = std::iter::repeat("?").take(ids_arquivo.len()).collect::<Vec<_>>().join(", ");
                let sql = format!("SELECT id FROM nota WHERE COALESCE(arquivada, 0) = 1 AND id IN ({marcadores})");
                let mut stmt = conn.prepare(&sql)?;
                let linhas = stmt.query_map(rusqlite::params_from_iter(ids_arquivo.iter()), |r| r.get::<_, String>(0))?;
                Ok(linhas.collect::<Result<_, _>>()?)
            })
            .await?
    };
    let tags_por_nota: HashMap<String, Vec<String>> = if ids.is_empty() {
        HashMap::new()
    } else {
        state
            .db
            .with_read(move |conn| {
                let marcadores = std::iter::repeat("?").take(ids.len()).collect::<Vec<_>>().join(", ");
                let sql = format!("SELECT nota_id, tag FROM nota_tag WHERE nota_id IN ({marcadores}) ORDER BY tag");
                let mut stmt = conn.prepare(&sql)?;
                let mut mapa: HashMap<String, Vec<String>> = HashMap::new();
                let linhas = stmt.query_map(rusqlite::params_from_iter(ids.iter()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
                for linha in linhas {
                    let (nota_id, tag) = linha?;
                    mapa.entry(nota_id).or_default().push(tag);
                }
                Ok(mapa)
            })
            .await?
    };

    let mut items = Vec::with_capacity(visiveis.len());
    for (id, titulo, modo, pasta, espaco, criado_em, atualizado_em, ultima_revisao_em, criado_por, criado_por_nome, corpo) in visiveis {
        let tags = tags_por_nota.get(id).cloned().unwrap_or_default();
        items.push(NotaResumo {
            id: id.clone(),
            corpo: corpo.clone(),
            titulo: titulo.clone(),
            modo: modo.clone(),
            pasta: pasta.clone(),
            espaco: espaco.clone(),
            criado_em: criado_em.clone(),
            atualizado_em: atualizado_em.clone(),
            ultima_revisao_em: ultima_revisao_em.clone(),
            tags,
            criado_por: criado_por.clone(),
            criado_por_nome: criado_por_nome.clone(),
            arquivada: arquivadas.contains(id),
        });
    }

    let next_cursor = if tem_mais {
        visiveis.last().map(|(id, _, _, _, _, _, atualizado_em, ..)| codificar(atualizado_em, id))
    } else {
        None
    };

    Ok(Json(Pagina { items, next_cursor }))
}

#[derive(Debug, Deserialize)]
pub struct CriarNotaPayload {
    /// Em branco é aceito: o título nasce do começo do corpo (o front deixa passar tudo; o servidor acompanha).
    #[serde(default)]
    pub titulo: String,
    #[serde(default)]
    pub corpo: Option<String>,
    /// Caminho relativo sob `Notas/`, `None`/vazio = raiz.
    #[serde(default)]
    pub pasta: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub espaco: Option<String>,
    #[serde(default)]
    pub modo: Option<NotaModo>,
}

pub async fn criar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Json(payload): Json<CriarNotaPayload>) -> AppResult<Json<serde_json::Value>> {
    // Sem título e sem corpo não há o que guardar; com qualquer um dos dois a nota é criada.
    let Some(titulo) = naming::titulo_ou_do_corpo(&payload.titulo, payload.corpo.as_deref().unwrap_or("")) else {
        return Err(AppError::validation(vec![CampoInvalido {
            campo: "titulo".into(),
            motivo: "não pode ser vazio".into(),
        }]));
    };
    let espaco: Espaco = payload
        .espaco
        .as_deref()
        .unwrap_or("pessoal")
        .parse()
        .map_err(|motivo: String| AppError::validation(vec![CampoInvalido { campo: "espaco".into(), motivo }]))?;

    let pasta_relativa = payload.pasta.as_deref().filter(|p| !p.is_empty());
    crate::espacos::validar_pasta(pasta_relativa)?;
    crate::espacos::exigir_acesso(&state, &usuario.0, &espaco.to_string()).await?;
    crate::routes::seguro::exigir_pasta_aberta(&state, &usuario.0, &espaco.to_string(), pasta_relativa).await?;
    let raiz = crate::espacos::raiz(&state, &crate::espacos::fisica(&espaco.to_string(), &usuario.0), "Notas").await?;
    let dir = match pasta_relativa {
        Some(p) => raiz.join(p),
        None => raiz,
    };
    std::fs::create_dir_all(&dir)?;

    let nome_arquivo = naming::nome_padrao(false, &titulo);
    let caminho_absoluto = naming::caminho_sem_colisao(&dir, &nome_arquivo, "md");

    let agora = Utc::now();
    let front_matter = NotaFrontMatter {
        id: new_id(),
        titulo: titulo.clone(),
        tipo: Default::default(),
        aliases: vec![titulo.clone()],
        arquivada: false,
        extras: [("versao".to_string(), serde_yaml::Value::Number(1.into()))].into_iter().collect(),
        modo: payload.modo.unwrap_or_default(),
        criado_em: agora,
        atualizado_em: agora,
        tags: ecos_core::tags::normalizar_lista(&payload.tags),
        pasta_id: pasta_relativa.map(str::to_string),
        espaco,
        tarefa_vinculada_id: None,
        ultima_revisao_em: None,
        criado_por: Some(usuario.0.clone()),
    };
    let corpo = payload.corpo.unwrap_or_default();
    let conteudo = frontmatter::serialize(&front_matter, &corpo)?;
    nv::gravar_atomico(caminho_absoluto.clone(), conteudo.into_bytes()).await?;

    // Incremental: só esta nota (a reconstrução completa fica para o boot e o watcher).
    reindexar_itens(&state.db, &state.config.notes_root, &[Mudanca::Escrito(relativo(&state.config.notes_root, &caminho_absoluto))]).await?;

    Ok(Json(serde_json::json!({
        "id": front_matter.id,
        "titulo": front_matter.titulo,
        "modo": front_matter.modo,
        "espaco": front_matter.espaco.to_string(),
        "pasta": pasta_relativa,
        "criado_em": front_matter.criado_em,
        "atualizado_em": front_matter.atualizado_em,
    })))
}

#[derive(Debug, Deserialize)]
pub struct ImportarNotaPayload {
    /// Nome do arquivo `.md` (com ou sem extensão) — vira o título se o texto não tiver `# Título`.
    pub nome: String,
    pub conteudo: String,
    #[serde(default)]
    pub pasta: Option<String>,
    #[serde(default)]
    pub espaco: Option<String>,
}

/// Importa um `.md` de fora (arrastado para a aba Notas): mesma "adoção" do arquivo solto na pasta —
/// completa o front-matter que faltar e nunca mexe no corpo.
pub async fn importar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Json(payload): Json<ImportarNotaPayload>) -> AppResult<Json<serde_json::Value>> {
    let pasta_relativa = payload.pasta.as_deref().filter(|p| !p.is_empty());
    crate::espacos::validar_pasta(pasta_relativa)?;
    crate::routes::seguro::exigir_pasta_aberta(&state, &usuario.0, payload.espaco.as_deref().unwrap_or("pessoal"), pasta_relativa).await?;
    let nome = payload.nome.trim().trim_end_matches(".md").trim_end_matches(".MD");
    if nome.is_empty() {
        return Err(AppError::validation(vec![CampoInvalido { campo: "nome".into(), motivo: "não pode ser vazio".into() }]));
    }
    let agora = Utc::now();
    let conteudo = ecos_core::adotar::adotar(&payload.conteudo, nome, agora, agora)
        .map_err(|e| AppError::validation(vec![CampoInvalido { campo: "conteudo".into(), motivo: e.to_string() }]))?
        .unwrap_or(payload.conteudo);
    let doc = frontmatter::parse::<NotaFrontMatter>(&conteudo)?;

    let espaco = payload.espaco.as_deref().unwrap_or("pessoal");
    espaco.parse::<ecos_core::types::Espaco>().map_err(|motivo| AppError::validation(vec![CampoInvalido { campo: "espaco".into(), motivo }]))?;
    crate::espacos::exigir_acesso(&state, &usuario.0, espaco).await?;
    let raiz = crate::espacos::raiz(&state, &crate::espacos::fisica(espaco, &usuario.0), "Notas").await?;
    let dir = match pasta_relativa {
        Some(p) => raiz.join(p),
        None => raiz,
    };
    std::fs::create_dir_all(&dir)?;
    let mut doc = doc;
    doc.front_matter.espaco = espaco.parse().unwrap_or(doc.front_matter.espaco);
    doc.front_matter.criado_por = Some(usuario.0.clone());
    let conteudo = frontmatter::serialize(&doc.front_matter, &doc.body)?;
    let caminho_absoluto = naming::caminho_sem_colisao(&dir, &naming::nome_padrao(false, nome), "md");
    nv::gravar_atomico(caminho_absoluto.clone(), conteudo.into_bytes()).await?;
    reindexar_itens(&state.db, &state.config.notes_root, &[Mudanca::Escrito(relativo(&state.config.notes_root, &caminho_absoluto))]).await?;

    Ok(Json(serde_json::json!({
        "id": doc.front_matter.id,
        "titulo": doc.front_matter.titulo,
        "pasta": pasta_relativa,
    })))
}

pub(crate) async fn caminho_por_id(state: &AppState, usuario_id: &str, id: &str) -> AppResult<String> {
    let id_owned = id.to_string();
    let visivel = crate::espacos::visivel_item_sql("", usuario_id);
    let caminho: Option<String> = state
        .db
        .with_read(move |conn| conn.query_row(&format!("SELECT caminho_arquivo FROM nota WHERE id = ?1 AND {visivel}"), [&id_owned], |r| r.get(0)).optional())
        .await?;
    caminho.ok_or(AppError::new(ErrorCode::NotFound))
}

pub async fn obter(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    let caminho_relativo = caminho_por_id(&state, &usuario.0, &id).await?;
    let bruto = nv::ler(&absoluto(&state, &caminho_relativo)).await?;
    let doc = frontmatter::parse::<NotaFrontMatter>(&bruto)?;
    Ok(Json(serde_json::json!({
        "id": doc.front_matter.id,
        "versao": nv::versao(&doc.front_matter),
        "titulo": doc.front_matter.titulo,
        "modo": doc.front_matter.modo,
        "tags": doc.front_matter.tags,
        "espaco": doc.front_matter.espaco.to_string(),
        "criado_em": doc.front_matter.criado_em,
        "atualizado_em": doc.front_matter.atualizado_em,
        "ultima_revisao_em": doc.front_matter.ultima_revisao_em,
        "caminho_arquivo": caminho_relativo,
        "corpo": doc.body,
        "arquivada": doc.front_matter.arquivada,
    })))
}

#[derive(Debug, Deserialize)]
pub struct AtualizarNotaPayload {
    /// Com o título mudando, reescreve os wikilinks que apontavam para o item (mesmo fluxo de `/renomear`).
    /// O cliente manda a preferência "Atualizar links internos"; ausente = só renomeia (compatível).
    #[serde(default)]
    pub reescrever_links: bool,
    #[serde(default)]
    pub titulo: Option<String>,
    #[serde(default)]
    pub pasta: Option<String>,
    #[serde(default)]
    pub espaco: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub corpo: Option<String>,
    /// Marca "revisado" manual (alimenta o critério Esquecimento, seção 4.1).
    #[serde(default)]
    pub marcar_revisado: bool,
    /// `versao` que o cliente tinha ao editar; diferente da atual = 409 `CONFLICT`. Ausente = sem checagem.
    #[serde(default)]
    pub base_versao: Option<u64>,
}

/// Título que o índice já guarda para a nota (uma leitura pontual).
async fn titulo_indexado(state: &AppState, id: &str) -> Option<String> {
    let id = id.to_string();
    state
        .db
        .with_read(move |conn| Ok(conn.query_row("SELECT titulo FROM nota WHERE id = ?1", [&id], |r| r.get::<_, String>(0)).optional()?))
        .await
        .ok()
        .flatten()
}

pub async fn atualizar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>, Json(mut payload): Json<AtualizarNotaPayload>) -> AppResult<Json<serde_json::Value>> {
    // Título em branco no meio da digitação (a pessoa apagou para reescrever): o resto da edição segue e o título atual fica.
    payload.titulo = payload.titulo.filter(|t| !t.trim().is_empty());
    // O mesmo título de antes não é renomeação: sem isto, cada autosave com "Atualizar links" ligado planejava a troca de links
    // carregando todos os itens da pessoa (e gravando um diário de desfazer) para não mudar nada.
    if payload.titulo.is_some() && titulo_indexado(&state, &id).await == payload.titulo {
        payload.titulo = None;
    }
    if payload.reescrever_links && payload.titulo.is_some() {
        // A renomeação grava antes do PATCH (e soma versão): confere a base aqui e não de novo depois.
        if let Some(base) = payload.base_versao.take() {
            let caminho = absoluto(&state, &caminho_por_id(&state, &usuario.0, &id).await?);
            let _trava = nv::travar(&id).await;
            let doc = frontmatter::parse::<NotaFrontMatter>(&nv::ler(&caminho).await?)?;
            nv::checar_base(Some(base), &doc.front_matter, &doc.body)?;
        }
        if let Some(titulo) = payload.titulo.take() {
            crate::routes::renomear::renomear_com_links(&state, &usuario, ecos_core::wikilink::TipoItem::Nota, &id, &titulo, None).await?;
        }
    }
    atualizar_sem_links(State(state), Extension(usuario), Path(id), Json(payload)).await
}

/// O PATCH em si, sem reescrever links de outros arquivos (usado também por `renomear`).
pub async fn atualizar_sem_links(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>, Json(payload): Json<AtualizarNotaPayload>) -> AppResult<Json<serde_json::Value>> {
    let caminho_relativo_atual = caminho_por_id(&state, &usuario.0, &id).await?;
    crate::espacos::validar_pasta(payload.pasta.as_deref())?;
    crate::routes::seguro::exigir_pasta_aberta(&state, &usuario.0, "pessoal", payload.pasta.as_deref()).await?;
    let _trava = nv::travar(&id).await;
    // O caminho pode ter mudado enquanto esperava a trava (outro PATCH renomeou/moveu).
    let caminho_relativo_atual = caminho_por_id(&state, &usuario.0, &id).await.unwrap_or(caminho_relativo_atual);
    let caminho_absoluto_atual = absoluto(&state, &caminho_relativo_atual);
    let bruto = nv::ler(&caminho_absoluto_atual).await?;
    let doc = frontmatter::parse::<NotaFrontMatter>(&bruto)?;
    nv::checar_base(payload.base_versao, &doc.front_matter, &doc.body)?;
    let mut fm = doc.front_matter;
    let mut corpo = doc.body;

    let titulo_antes = fm.titulo.clone();
    if let Some(titulo) = &payload.titulo {
        fm.titulo = titulo.clone();
        ecos_core::naming::atualizar_aliases(&mut fm.aliases, Some(&titulo_antes), titulo);
    }
    let espaco_antes = fm.espaco.to_string();
    if let Some(espaco) = payload.espaco {
        fm.espaco = espaco.parse().map_err(|motivo: String| AppError::validation(vec![CampoInvalido { campo: "espaco".into(), motivo }]))?;
    }
    if let Some(tags) = payload.tags {
        fm.tags = ecos_core::tags::atualizar_preservando(&fm.tags, &tags);
    }
    if let Some(novo_corpo) = payload.corpo {
        nv::snapshot_antes_de_gravar(&state, &id, &bruto, &corpo, &novo_corpo).await?;
        corpo = novo_corpo;
    }
    let versao_nova = nv::incrementar(&mut fm);
    fm.atualizado_em = Utc::now();
    if payload.marcar_revisado {
        fm.ultima_revisao_em = Some(fm.atualizado_em);
    }

    // `pasta` ausente = não mexe; `pasta: ""` explícito = mover pra raiz;
    // `pasta: "X"` = mover pra `Notas/X`.
    if fm.espaco.to_string() != espaco_antes {
        crate::espacos::exigir_acesso(&state, &usuario.0, &fm.espaco.to_string()).await?;
    }
    let raiz_destino = crate::espacos::raiz(&state, &crate::espacos::fisica(&fm.espaco.to_string(), &usuario.0), "Notas").await?;
    let dir_destino = match payload.pasta.as_deref() {
        Some(p) if !p.is_empty() => raiz_destino.join(p),
        Some(_) => raiz_destino.clone(),
        None if fm.espaco.to_string() != espaco_antes => raiz_destino.clone(),
        None => caminho_absoluto_atual
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| raiz_destino.clone()),
    };
    std::fs::create_dir_all(&dir_destino)?;

    if let Some(p) = payload.pasta.as_deref() {
        fm.pasta_id = if p.is_empty() { None } else { Some(p.to_string()) };
    }

    let nome_atual = caminho_absoluto_atual.file_stem().and_then(|n| n.to_str());
    let nome_arquivo = naming::nome_ao_editar(false, nome_atual, fm.titulo != titulo_antes, &fm.titulo);
    let caminho_absoluto_destino = if dir_destino.join(format!("{nome_arquivo}.md")) == caminho_absoluto_atual {
        caminho_absoluto_atual.clone()
    } else {
        naming::caminho_sem_colisao(&dir_destino, &nome_arquivo, "md")
    };

    let conteudo = frontmatter::serialize(&fm, &corpo)?;

    if caminho_absoluto_destino == caminho_absoluto_atual {
        nv::gravar_atomico(caminho_absoluto_atual.clone(), conteudo.into_bytes()).await?;
    } else {
        nv::gravar_atomico(caminho_absoluto_destino.clone(), conteudo.into_bytes()).await?;
        std::fs::remove_file(&caminho_absoluto_atual)?;
        // `_anexos/<id>` (tinta do Modo de escrita, anexos locais) mora ao lado do `.md`: muda de pasta junto.
        let anexos_antes = anexos_dir(&state, &id, &caminho_relativo_atual);
        let anexos_depois = dir_destino.join("_anexos").join(&id);
        if anexos_antes.is_dir() && anexos_antes != anexos_depois && !anexos_depois.exists() {
            std::fs::create_dir_all(dir_destino.join("_anexos"))?;
            std::fs::rename(&anexos_antes, &anexos_depois)?;
            if let Some(pasta) = anexos_antes.parent() { let _ = std::fs::remove_dir(pasta); }
        }
        // A biblioteca de mídia é por espaço: o que o corpo referencia vai junto para o novo espaço.
        if fm.espaco.to_string() != espaco_antes {
            if let Err(err) = crate::espacos::levar_midia(&state.config.notes_root, &corpo, &crate::espacos::fisica(&espaco_antes, &usuario.0), &crate::espacos::fisica(&fm.espaco.to_string(), &usuario.0)) {
                tracing::warn!(error = %err, "não foi possível levar a mídia para o novo espaço");
            }
        }
    }

    let raiz = &state.config.notes_root;
    let mut mudancas = vec![Mudanca::Escrito(relativo(raiz, &caminho_absoluto_destino))];
    if caminho_absoluto_destino != caminho_absoluto_atual {
        mudancas.push(Mudanca::Removido(relativo(raiz, &caminho_absoluto_atual)));
    }
    reindexar_itens(&state.db, raiz, &mudancas).await?;

    Ok(Json(serde_json::json!({ "id": fm.id, "titulo": fm.titulo, "atualizado_em": fm.atualizado_em, "versao": versao_nova })))
}

/// `{escopo: "apenas_eu"|"todos"}` no corpo (seção 11.4) — não muda o efeito
/// local, já que só existe uma cópia física do arquivo por instância; a
/// distinção importa pro sync entre dispositivos de Equipe (seção 6), fora
/// de escopo do reindex síncrono, por isso não é lida aqui.
#[derive(Debug, Deserialize)]
pub struct ArquivarPayload {
    pub arquivada: bool,
}

/// Arquiva ou desarquiva a nota: grava `arquivada` no front-matter; o arquivo não muda de lugar.
pub async fn arquivar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>, Json(payload): Json<ArquivarPayload>) -> AppResult<Json<serde_json::Value>> {
    let caminho_relativo = caminho_por_id(&state, &usuario.0, &id).await?;
    let caminho_absoluto = absoluto(&state, &caminho_relativo);
    let _trava = nv::travar(&id).await;
    let bruto = nv::ler(&caminho_absoluto).await?;
    let doc = frontmatter::parse::<NotaFrontMatter>(&bruto)?;
    let mut fm = doc.front_matter;
    if fm.arquivada != payload.arquivada {
        fm.arquivada = payload.arquivada;
        nv::incrementar(&mut fm);
        nv::gravar_atomico(caminho_absoluto.clone(), frontmatter::serialize(&fm, &doc.body)?.into_bytes()).await?;
        reindexar_itens(&state.db, &state.config.notes_root, &[Mudanca::Escrito(caminho_relativo)]).await?;
    }
    Ok(Json(serde_json::json!({ "id": fm.id, "arquivada": fm.arquivada })))
}

pub async fn excluir(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    let caminho_relativo = caminho_por_id(&state, &usuario.0, &id).await?;
    let _trava = nv::travar(&id).await;
    let bruto = nv::ler(&absoluto(&state, &caminho_relativo)).await?;
    let doc = frontmatter::parse::<NotaFrontMatter>(&bruto)?;
    crate::routes::lixeira::mover(&state, &caminho_relativo, "nota", &doc.front_matter.titulo, &anexos_dir(&state, &id, &caminho_relativo))?;
    reindexar_itens(&state.db, &state.config.notes_root, &[Mudanca::Removido(caminho_relativo)]).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn links(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    caminho_por_id(&state, &usuario.0, &id).await?;
    Ok(Json(crate::routes::links::links_do_item(&state, &usuario.0, ecos_core::wikilink::TipoItem::Nota, &id).await?))
}

pub(crate) fn anexos_dir(state: &AppState, nota_id: &str, caminho_relativo: &str) -> PathBuf {
    let pai = absoluto(state, caminho_relativo)
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| state.config.notes_root.clone());
    pai.join("_anexos").join(nota_id)
}

// --- Anexos (biblioteca global `src/Media`, referenciada em Markdown) -----

/// Upload real (`multipart/form-data`, campo `arquivo`) — grava em
/// `src/Media/AAAA-MM/` e devolve o corpo já com a referência Markdown anexada
/// ao final, pro cliente atualizar o editor sem um segundo round trip.
pub async fn enviar_anexo(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(id): Path<String>, multipart: Multipart) -> AppResult<Json<serde_json::Value>> {
    let caminho_relativo = caminho_por_id(&state, &usuario.0, &id).await?;
    // A mídia vai para a biblioteca do espaço onde o item mora.
    let espaco = crate::espacos::espaco_do_caminho(&state.config.notes_root, &caminho_relativo).unwrap_or_else(|| crate::espacos::fisica("pessoal", &usuario.0));
    let midia = crate::routes::media::enviar_para_biblioteca(&state, &espaco, multipart).await?;
    let referencia_relativa = midia.caminho;
    let _trava = nv::travar(&id).await;
    let bruto = nv::ler(&absoluto(&state, &caminho_relativo)).await?;
    let doc = frontmatter::parse::<NotaFrontMatter>(&bruto)?;
    let mut fm = doc.front_matter;
    fm.atualizado_em = Utc::now();
    let versao_nova = nv::incrementar(&mut fm);
    let linha_md = if midia.mime.starts_with("image/") {
        format!("![{}]({referencia_relativa})", midia.nome)
    } else {
        format!("[{}]({referencia_relativa})", midia.nome)
    };
    let novo_corpo = if doc.body.trim().is_empty() { linha_md.clone() } else { format!("{}\n\n{linha_md}", doc.body.trim_end()) };
    let conteudo = frontmatter::serialize(&fm, &novo_corpo)?;
    nv::gravar_atomico(absoluto(&state, &caminho_relativo), conteudo.into_bytes()).await?;
    reindexar_itens(&state.db, &state.config.notes_root, &[Mudanca::Escrito(caminho_relativo.clone())]).await?;

    Ok(Json(serde_json::json!({
        "nome_arquivo": midia.nome,
        "url_relativa": referencia_relativa,
        "tamanho_bytes": midia.tamanho_bytes,
        "corpo": novo_corpo,
        "versao": versao_nova,
    })))
}

/// Serve o próprio arquivo (download/preview) — sem autenticação extra além
/// da sessão já exigida por `rotas_protegidas` (seção 11.1).
pub async fn obter_anexo(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path((id, nome_arquivo)): Path<(String, String)>) -> AppResult<([(axum::http::HeaderName, String); 1], Vec<u8>)> {
    let caminho_relativo = caminho_por_id(&state, &usuario.0, &id).await?;
    // O nome chega decodificado (`%2F` vira `/`): sem esta checagem, `../../..` alcança arquivos de outro espaço.
    if !crate::espacos::nome_de_arquivo_seguro(&nome_arquivo) {
        return Err(AppError::new(ErrorCode::NotFound));
    }
    let caminho = anexos_dir(&state, &id, &caminho_relativo).join(&nome_arquivo);
    if !caminho.is_file() {
        return Err(AppError::new(ErrorCode::NotFound));
    }
    let bytes = std::fs::read(&caminho)?;
    Ok(([(axum::http::header::CONTENT_TYPE, mime_por_extensao(&nome_arquivo).to_string())], bytes))
}

/// Limite explícito do corpo de uma nota (o padrão do axum é 2 MB).
pub const TAMANHO_MAXIMO_NOTA_BYTES: usize = 10 * 1024 * 1024;

/// O extrator do axum devolve 413 em texto puro e em inglês; troca pelo
/// formato do catálogo `{error, message}`.
pub async fn traduzir_413(resposta: axum::response::Response) -> axum::response::Response {
    use axum::response::IntoResponse;
    if resposta.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE {
        return crate::error::AppError::new(ecos_core::ErrorCode::NoteTooLarge).into_response();
    }
    resposta
}
