//! Canvas (mesa de conexões): posições salvas por pessoa e ligações feitas arrastando de um cartão a outro.
//!
//! Posições: `GET/PUT/DELETE /canvas/layout`. Cada pessoa tem o próprio arranjo por contexto (espaço ou "todos") e
//! por modo de agrupamento. O servidor não interpreta as chaves (ids de item ou `g:<moldura>`): só guarda, limita e
//! devolve — quem desenha é o cliente. Nada aqui é visível a outra pessoa.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::{Extension, Json};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult, CampoInvalido};
use crate::middleware::auth_guard::UsuarioAutenticado;
use crate::state::AppState;

const MODOS: [&str; 3] = ["livre", "grupo", "subgrupo"];
/// Um PUT grava no máximo isto (o modo livre congela a mesa inteira na 1ª mexida).
const MAX_POR_ENVIO: usize = 20_000;
const MAX_CHAVE: usize = 600;
const MAX_CONTEXTO: usize = 200;
/// Coordenadas absurdas (NaN, infinito, fora de ±10 milhões) são recusadas.
const MAX_COORD: f64 = 10_000_000.0;

#[derive(Debug, Deserialize)]
pub struct ParametrosLayout {
    pub contexto: String,
    pub modo: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq)]
pub struct Posicao {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Serialize)]
pub struct LayoutCanvas {
    pub posicoes: HashMap<String, Posicao>,
}

fn invalido(campo: &str, motivo: &str) -> AppError {
    AppError::validation(vec![CampoInvalido { campo: campo.into(), motivo: motivo.into() }])
}

fn validar_contexto_modo(contexto: &str, modo: &str) -> AppResult<()> {
    if contexto.trim().is_empty() || contexto.len() > MAX_CONTEXTO {
        return Err(invalido("contexto", "contexto vazio ou longo demais"));
    }
    if !MODOS.contains(&modo) {
        return Err(invalido("modo", "use livre, grupo ou subgrupo"));
    }
    Ok(())
}

/// `GET /canvas/layout?contexto&modo`
pub async fn obter_layout(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Query(p): Query<ParametrosLayout>) -> AppResult<Json<LayoutCanvas>> {
    validar_contexto_modo(&p.contexto, &p.modo)?;
    let uid = usuario.0.clone();
    let posicoes = state
        .db
        .with_read(move |conn| {
            let mut stmt = conn.prepare("SELECT chave, x, y FROM canvas_posicao WHERE usuario_id = ?1 AND contexto = ?2 AND modo = ?3")?;
            let linhas = stmt.query_map(rusqlite::params![uid, p.contexto, p.modo], |r| Ok((r.get::<_, String>(0)?, Posicao { x: r.get(1)?, y: r.get(2)? })))?;
            linhas.collect::<Result<HashMap<_, _>, _>>()
        })
        .await?;
    Ok(Json(LayoutCanvas { posicoes }))
}

#[derive(Debug, Deserialize)]
pub struct SalvarLayoutPayload {
    pub contexto: String,
    pub modo: String,
    /// Só as que mudaram; as outras continuam como estão.
    #[serde(default)]
    pub posicoes: HashMap<String, Posicao>,
    /// Chaves a esquecer (ex.: item tirado da mesa). Aplicado antes das posições.
    #[serde(default)]
    pub remover: Vec<String>,
}

/// `PUT /canvas/layout` — grava (insere ou substitui) as posições enviadas, numa transação.
pub async fn salvar_layout(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Json(p): Json<SalvarLayoutPayload>) -> AppResult<Json<serde_json::Value>> {
    validar_contexto_modo(&p.contexto, &p.modo)?;
    if p.posicoes.len() > MAX_POR_ENVIO || p.remover.len() > MAX_POR_ENVIO {
        return Err(invalido("posicoes", "posições demais num envio só"));
    }
    for (chave, pos) in &p.posicoes {
        if chave.is_empty() || chave.len() > MAX_CHAVE {
            return Err(invalido("posicoes", "chave vazia ou longa demais"));
        }
        if !pos.x.is_finite() || !pos.y.is_finite() || pos.x.abs() > MAX_COORD || pos.y.abs() > MAX_COORD {
            return Err(invalido("posicoes", "coordenada inválida"));
        }
    }
    let total = p.posicoes.len();
    let removidas = p.remover.len();
    let uid = usuario.0.clone();
    let agora = Utc::now().to_rfc3339();
    state
        .db
        .with(move |conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut del = tx.prepare("DELETE FROM canvas_posicao WHERE usuario_id = ?1 AND contexto = ?2 AND modo = ?3 AND chave = ?4")?;
                for chave in &p.remover {
                    del.execute(rusqlite::params![uid, p.contexto, p.modo, chave])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO canvas_posicao (usuario_id, contexto, modo, chave, x, y, atualizado_em) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
                     ON CONFLICT (usuario_id, contexto, modo, chave) DO UPDATE SET x = excluded.x, y = excluded.y, atualizado_em = excluded.atualizado_em",
                )?;
                for (chave, pos) in &p.posicoes {
                    stmt.execute(rusqlite::params![uid, p.contexto, p.modo, chave, pos.x, pos.y, agora])?;
                }
            }
            tx.commit()
        })
        .await?;
    Ok(Json(serde_json::json!({ "gravadas": total, "removidas": removidas })))
}

/// `DELETE /canvas/layout?contexto&modo` — "Reorganizar": esquece o arranjo manual daquele modo.
pub async fn apagar_layout(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Query(p): Query<ParametrosLayout>) -> AppResult<Json<serde_json::Value>> {
    validar_contexto_modo(&p.contexto, &p.modo)?;
    let uid = usuario.0.clone();
    let apagadas = state
        .db
        .with(move |conn| conn.execute("DELETE FROM canvas_posicao WHERE usuario_id = ?1 AND contexto = ?2 AND modo = ?3", rusqlite::params![uid, p.contexto, p.modo]))
        .await?;
    Ok(Json(serde_json::json!({ "apagadas": apagadas })))
}

// ---------------------------------------------------------------------------------------------- ligações

#[derive(Debug, Deserialize, Clone)]
pub struct PontaLigacao {
    /// `nota` | `tarefa` | `tag` | `arquivo`
    pub tipo: String,
    /// Id do item; para tag, o nome (com ou sem `tag:`/`#`); para arquivo, o caminho relativo ao espaço.
    pub id: String,
}

#[derive(Debug, Deserialize)]
pub struct LigacaoPayload {
    pub origem: PontaLigacao,
    pub destino: PontaLigacao,
}

fn eh_item(t: &str) -> bool {
    t == "nota" || t == "tarefa"
}

/// Quem recebe a escrita é sempre uma nota ou tarefa: tag e arquivo não têm corpo.
fn ordenar(p: LigacaoPayload) -> AppResult<(PontaLigacao, PontaLigacao)> {
    let validos = ["nota", "tarefa", "tag", "arquivo"];
    if !validos.contains(&p.origem.tipo.as_str()) || !validos.contains(&p.destino.tipo.as_str()) {
        return Err(invalido("tipo", "tipo de item desconhecido"));
    }
    let (a, b) = if eh_item(&p.origem.tipo) {
        (p.origem, p.destino)
    } else if eh_item(&p.destino.tipo) {
        (p.destino, p.origem)
    } else {
        return Err(invalido("destino", "ligue a uma nota ou tarefa"));
    };
    if a.tipo == b.tipo && a.id == b.id {
        return Err(invalido("destino", "um item não se liga a ele mesmo"));
    }
    Ok((a, b))
}

fn nome_tag(id: &str) -> String {
    id.trim().trim_start_matches("tag:").trim_start_matches('#').trim().to_string()
}

/// Título e espaço do item (só se a pessoa enxerga).
async fn titulo_e_espaco(state: &AppState, uid: &str, tipo: &str, id: &str) -> AppResult<(String, String)> {
    let tabela = if tipo == "nota" { "nota" } else { "tarefa" };
    let sql = format!("SELECT x.titulo, x.espaco FROM {tabela} x WHERE x.id = ?1 AND {}", crate::espacos::visivel_item_sql("x", uid));
    let id = id.to_string();
    let r = state
        .db
        .with_read(move |conn| {
            use rusqlite::OptionalExtension;
            conn.query_row(&sql, [&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional()
        })
        .await?;
    r.ok_or_else(|| AppError::new(ecos_core::ErrorCode::NotFound))
}

/// Lê o item que recebe a escrita: corpo, tags, espaço e versão (nota tem; tarefa não expõe).
async fn ler_item(state: &AppState, usuario: &UsuarioAutenticado, tipo: &str, id: &str) -> AppResult<serde_json::Value> {
    use axum::extract::Path;
    let Json(v) = if tipo == "nota" {
        crate::routes::notas::obter(State(state.clone()), Extension(usuario.clone()), Path(id.to_string())).await?
    } else {
        crate::routes::tarefas::obter(State(state.clone()), Extension(usuario.clone()), Path(id.to_string())).await?
    };
    Ok(v)
}

/// Grava pelo mesmo caminho do PATCH (trava, versão, histórico, reindex).
async fn gravar(state: &AppState, usuario: &UsuarioAutenticado, tipo: &str, id: &str, mudanca: serde_json::Value) -> AppResult<()> {
    use axum::extract::Path;
    let erro = |e: serde_json::Error| AppError::validation(vec![CampoInvalido { campo: "corpo".into(), motivo: e.to_string() }]);
    if tipo == "nota" {
        let payload = serde_json::from_value(mudanca).map_err(erro)?;
        let _ = crate::routes::notas::atualizar_sem_links(State(state.clone()), Extension(usuario.clone()), Path(id.to_string()), Json(payload)).await?;
    } else {
        let payload = serde_json::from_value(mudanca).map_err(erro)?;
        let _ = crate::routes::tarefas::atualizar_sem_links(State(state.clone()), Extension(usuario.clone()), Path(id.to_string()), Json(payload)).await?;
    }
    Ok(())
}

fn tags_de(v: &serde_json::Value) -> Vec<String> {
    v["tags"].as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

async fn alvo_da_ponta(state: &AppState, uid: &str, escritor_espaco: &str, b: &PontaLigacao) -> AppResult<ecos_core::secao_conexoes::Alvo> {
    use ecos_core::secao_conexoes::Alvo;
    use ecos_core::wikilink::TipoItem;
    match b.tipo.as_str() {
        "nota" | "tarefa" => {
            let (titulo, espaco) = titulo_e_espaco(state, uid, &b.tipo, &b.id).await?;
            if espaco != escritor_espaco {
                return Err(AppError::new(ecos_core::ErrorCode::ValidationError).with_message("Só dá para ligar itens do mesmo espaço."));
            }
            Ok(Alvo::Item { tipo: if b.tipo == "nota" { TipoItem::Nota } else { TipoItem::Tarefa }, titulo })
        }
        _ => {
            if !crate::espacos::caminho_relativo_seguro(&b.id) {
                return Err(invalido("destino", "caminho de arquivo inválido"));
            }
            Ok(Alvo::Arquivo { caminho: b.id.replace('\\', "/") })
        }
    }
}

/// `POST /canvas/conectar` — liga dois itens. Nota/tarefa/arquivo: `- [[...]]` na seção `## Conexões` do corpo;
/// tag: a tag entra no item. Ligação que já existe (na seção ou no texto) não duplica: `{ "ja_existia": true }`.
pub async fn conectar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Json(p): Json<LigacaoPayload>) -> AppResult<Json<serde_json::Value>> {
    let (a, b) = ordenar(p)?;
    let item = ler_item(&state, &usuario, &a.tipo, &a.id).await?;
    let espaco = item["espaco"].as_str().unwrap_or_default().to_string();
    if b.tipo == "tag" {
        let tag = nome_tag(&b.id);
        if tag.is_empty() {
            return Err(invalido("destino", "tag vazia"));
        }
        let mut tags = tags_de(&item);
        if tags.iter().any(|t| ecos_core::tags::canonica(t) == ecos_core::tags::canonica(&tag)) {
            return Ok(Json(serde_json::json!({ "ja_existia": true })));
        }
        tags.push(tag);
        gravar(&state, &usuario, &a.tipo, &a.id, serde_json::json!({ "tags": tags, "base_versao": item["versao"] })).await?;
        return Ok(Json(serde_json::json!({ "ja_existia": false })));
    }
    let alvo = alvo_da_ponta(&state, &usuario.0, &espaco, &b).await?;
    if alvo.texto_link().is_none() {
        return Err(AppError::new(ecos_core::ErrorCode::ValidationError).with_message("O título tem caracteres que não cabem num link ([, ] ou |)."));
    }
    let corpo = item["corpo"].as_str().unwrap_or_default();
    match ecos_core::secao_conexoes::adicionar(corpo, &alvo) {
        None => Ok(Json(serde_json::json!({ "ja_existia": true }))),
        Some(novo) => {
            gravar(&state, &usuario, &a.tipo, &a.id, serde_json::json!({ "corpo": novo, "base_versao": item["versao"] })).await?;
            Ok(Json(serde_json::json!({ "ja_existia": false })))
        }
    }
}

/// `POST /canvas/desconectar` — desfaz uma ligação. Só mexe na seção `## Conexões` (ou na tag); link escrito no meio
/// do texto volta 409 com `motivo: LINK_NO_TEXTO` e o item que contém o link, para o cliente oferecer "ver onde está".
pub async fn desconectar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Json(p): Json<LigacaoPayload>) -> AppResult<Json<serde_json::Value>> {
    use ecos_core::secao_conexoes::{remover, Remocao};
    let (a, b) = ordenar(p)?;
    // A ligação pode estar escrita em qualquer das duas pontas (A cita B ou B cita A): tenta as duas.
    let mut tentativas = vec![(a.clone(), b.clone())];
    if eh_item(&b.tipo) {
        tentativas.push((b.clone(), a.clone()));
    }
    let mut no_texto: Option<PontaLigacao> = None;
    for (escritor, outro) in tentativas {
        let item = ler_item(&state, &usuario, &escritor.tipo, &escritor.id).await?;
        if outro.tipo == "tag" {
            let tag = nome_tag(&outro.id);
            let tags = tags_de(&item);
            let restantes: Vec<String> = tags.iter().filter(|t| ecos_core::tags::canonica(t) != ecos_core::tags::canonica(&tag)).cloned().collect();
            if restantes.len() == tags.len() {
                continue;
            }
            gravar(&state, &usuario, &escritor.tipo, &escritor.id, serde_json::json!({ "tags": restantes, "base_versao": item["versao"] })).await?;
            return Ok(Json(serde_json::json!({ "removida": true })));
        }
        let espaco = item["espaco"].as_str().unwrap_or_default().to_string();
        let Ok(alvo) = alvo_da_ponta(&state, &usuario.0, &espaco, &outro).await else { continue };
        match remover(item["corpo"].as_str().unwrap_or_default(), &alvo) {
            Remocao::Removido(novo) => {
                gravar(&state, &usuario, &escritor.tipo, &escritor.id, serde_json::json!({ "corpo": novo, "base_versao": item["versao"] })).await?;
                return Ok(Json(serde_json::json!({ "removida": true })));
            }
            Remocao::NoTexto => no_texto = no_texto.or(Some(escritor)),
            Remocao::Ausente => {}
        }
    }
    match no_texto {
        Some(e) => Err(AppError::new(ecos_core::ErrorCode::Conflict)
            .with_message("O link está escrito no texto. Abra o item para apagá-lo de lá.")
            .with_extra("details", serde_json::json!({ "motivo": "LINK_NO_TEXTO", "item": { "tipo": e.tipo, "id": e.id } }))),
        None => Ok(Json(serde_json::json!({ "removida": false }))),
    }
}

#[cfg(test)]
mod testes {
    use axum::http::StatusCode;
    use serde_json::{json, Value};

    use crate::auth::session;
    use crate::auth::testes::{chamar, novo_estado, SEGREDO};

    async fn duas_pessoas() -> (crate::state::AppState, String, String) {
        let state = novo_estado();
        state.db.with(|c| {
            c.execute("INSERT INTO usuario (id, nome_usuario, senha_hash, recovery_key_hash) VALUES ('a', 'a', 'h', 'r'), ('b', 'b', 'h', 'r')", [])?;
            Ok(())
        }).await.unwrap();
        let t = |u: &str| session::emitir_access_token(u, SEGREDO).unwrap();
        (state, t("a"), t("b"))
    }

    #[tokio::test]
    async fn posicoes_sao_por_pessoa_contexto_e_modo() {
        let (state, a, b) = duas_pessoas().await;
        let (st, r) = chamar(&state, "PUT", "/api/v1/canvas/layout", Some(&a), json!({ "contexto": "pessoal", "modo": "grupo", "posicoes": { "n1": { "x": 10.0, "y": 20.0 }, "g:pessoal|Casa": { "x": -300.5, "y": 0.0 } } })).await;
        assert_eq!(st, StatusCode::OK, "{r}");
        // Atualiza só uma: a outra continua.
        chamar(&state, "PUT", "/api/v1/canvas/layout", Some(&a), json!({ "contexto": "pessoal", "modo": "grupo", "posicoes": { "n1": { "x": 11.0, "y": 21.0 } } })).await;
        let (_, l) = chamar(&state, "GET", "/api/v1/canvas/layout?contexto=pessoal&modo=grupo", Some(&a), Value::Null).await;
        assert_eq!(l["posicoes"]["n1"], json!({ "x": 11.0, "y": 21.0 }));
        assert_eq!(l["posicoes"]["g:pessoal|Casa"], json!({ "x": -300.5, "y": 0.0 }));
        // Outro modo, outro contexto e outra pessoa não veem nada.
        for (rota, tok) in [("/api/v1/canvas/layout?contexto=pessoal&modo=livre", &a), ("/api/v1/canvas/layout?contexto=todos&modo=grupo", &a), ("/api/v1/canvas/layout?contexto=pessoal&modo=grupo", &b)] {
            let (st, l) = chamar(&state, "GET", rota, Some(tok), Value::Null).await;
            assert_eq!(st, StatusCode::OK);
            assert_eq!(l["posicoes"], json!({}), "{rota}");
        }
        // Reorganizar apaga só aquele modo daquela pessoa.
        let (_, d) = chamar(&state, "DELETE", "/api/v1/canvas/layout?contexto=pessoal&modo=grupo", Some(&b), Value::Null).await;
        assert_eq!(d["apagadas"], 0);
        let (_, d) = chamar(&state, "DELETE", "/api/v1/canvas/layout?contexto=pessoal&modo=grupo", Some(&a), Value::Null).await;
        assert_eq!(d["apagadas"], 2);
        let (st, _) = chamar(&state, "GET", "/api/v1/canvas/layout?contexto=pessoal&modo=grupo", None, Value::Null).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn recusa_modo_contexto_e_coordenadas_invalidas() {
        let (state, a, _) = duas_pessoas().await;
        for corpo in [
            json!({ "contexto": "pessoal", "modo": "galaxia", "posicoes": {} }),
            json!({ "contexto": "", "modo": "livre", "posicoes": {} }),
            json!({ "contexto": "pessoal", "modo": "livre", "posicoes": { "n": { "x": 1e12, "y": 0.0 } } }),
            json!({ "contexto": "pessoal", "modo": "livre", "posicoes": { "": { "x": 0.0, "y": 0.0 } } }),
        ] {
            let (st, r) = chamar(&state, "PUT", "/api/v1/canvas/layout", Some(&a), corpo.clone()).await;
            assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{corpo} → {r}");
        }
        let (st, _) = chamar(&state, "GET", "/api/v1/canvas/layout?contexto=pessoal&modo=x", Some(&a), Value::Null).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    }
}
