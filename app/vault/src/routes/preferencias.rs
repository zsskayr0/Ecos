//! `/vault/preferencias` — escolhas de cada pessoa dentro do Cofre: conta padrão e a ordem das contas e das
//! categorias. São por pessoa (o autor da requisição), mesmo num Cofre de equipe compartilhado; `contas::listar`
//! e `categorias::listar` já devolvem tudo ordenado e com `padrao` por quem pergunta, então as telas não precisam
//! reaplicar nada.

use axum::extract::{Path, State};
use axum::Json;
use ecos_core::ErrorCode;
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub const CONTA_PADRAO: &str = "conta_padrao";
pub const ORDEM_CONTAS: &str = "ordem_contas";
pub const ORDEM_CATEGORIAS: &str = "ordem_categorias";
/// Esconde os valores monetários dos cards do Feed (fora do Cofre). Booleano, por pessoa; a ausência vale `false`.
pub const OCULTAR_VALORES_FEED: &str = "ocultar_valores_feed";
/// Horas sem uso até o Cofre trancar sozinho. É do cofre (do dono), não da pessoa: num Cofre de equipe vale para todos.
pub const AUTO_BLOQUEIO_HORAS: &str = "auto_bloqueio_horas";
pub const AUTO_BLOQUEIO_PADRAO_HORAS: u64 = 4;
pub const AUTO_BLOQUEIO_OPCOES: [u64; 5] = [1, 2, 4, 8, 24];
const CHAVES: [&str; 5] = [CONTA_PADRAO, ORDEM_CONTAS, ORDEM_CATEGORIAS, OCULTAR_VALORES_FEED, AUTO_BLOQUEIO_HORAS];

/// Limite de inatividade do cofre de `dono`, em horas (padrão de 4h quando nunca foi escolhido ou o valor é inválido).
pub(crate) fn auto_bloqueio_horas(conn: &Connection, dono: &str) -> rusqlite::Result<u64> {
    Ok(ler(conn, dono, AUTO_BLOQUEIO_HORAS)?.and_then(|v| v.as_u64()).filter(|h| AUTO_BLOQUEIO_OPCOES.contains(h)).unwrap_or(AUTO_BLOQUEIO_PADRAO_HORAS))
}
const MAXIMO_ITENS: usize = 2000;

/// Lê uma preferência de `usuario`; `None` quando nunca foi definida (ou o valor guardado não é JSON).
pub(crate) fn ler(conn: &Connection, usuario: &str, chave: &str) -> rusqlite::Result<Option<Value>> {
    let texto: Option<String> = conn.query_row("SELECT valor FROM preferencia WHERE usuario_id = ?1 AND chave = ?2", [usuario, chave], |r| r.get(0)).optional()?;
    Ok(texto.and_then(|t| serde_json::from_str(&t).ok()))
}

pub(crate) fn ler_ordem(conn: &Connection, usuario: &str, chave: &str) -> rusqlite::Result<Vec<String>> {
    Ok(ler(conn, usuario, chave)?
        .and_then(|v| v.as_array().map(|a| a.iter().filter_map(|i| i.as_str().map(str::to_string)).collect()))
        .unwrap_or_default())
}

/// Itens da ordem escolhida primeiro, na ordem escolhida; o que não está nela (itens novos) vai depois, na ordem em que veio.
pub(crate) fn ordenar_por(itens: &mut [Value], ordem: &[String]) {
    let posicao = |v: &Value| v["id"].as_str().and_then(|id| ordem.iter().position(|o| o == id)).unwrap_or(usize::MAX);
    itens.sort_by_key(posicao); // sort estável: os sem posição mantêm a ordem alfabética do SQL
}

pub async fn obter(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let usuario = crate::db::autor_atual().unwrap_or_default();
    let dono = crate::db::usuario_atual().unwrap_or_default();
    let resposta = state
        .db
        .with(move |conn| {
            Ok(serde_json::json!({
                AUTO_BLOQUEIO_HORAS: auto_bloqueio_horas(conn, &dono)?,
                CONTA_PADRAO: ler(conn, &usuario, CONTA_PADRAO)?.filter(|v| v.is_string()),
                ORDEM_CONTAS: ler_ordem(conn, &usuario, ORDEM_CONTAS)?,
                ORDEM_CATEGORIAS: ler_ordem(conn, &usuario, ORDEM_CATEGORIAS)?,
                OCULTAR_VALORES_FEED: ler(conn, &usuario, OCULTAR_VALORES_FEED)?.and_then(|v| v.as_bool()).unwrap_or(false),
            }))
        })
        .await?;
    Ok(Json(resposta))
}

#[derive(Debug, Deserialize)]
pub struct Corpo {
    pub valor: Value,
}

fn invalido(msg: &str) -> AppError {
    AppError::new(ErrorCode::ValidationError).with_message(msg)
}

pub async fn salvar(State(state): State<AppState>, Path(chave): Path<String>, Json(corpo): Json<Corpo>) -> AppResult<Json<Value>> {
    if !CHAVES.contains(&chave.as_str()) {
        return Err(invalido("preferência desconhecida"));
    }
    let usuario = if chave == AUTO_BLOQUEIO_HORAS { crate::db::usuario_atual().unwrap_or_default() } else { crate::db::autor_atual().unwrap_or_default() };
    let valor = if chave == AUTO_BLOQUEIO_HORAS {
        match corpo.valor.as_u64() {
            Some(h) if AUTO_BLOQUEIO_OPCOES.contains(&h) => Some(corpo.valor.clone()),
            _ => return Err(invalido("o Cofre tranca sozinho depois de 1, 2, 4, 8 ou 24 horas sem uso")),
        }
    } else if chave == CONTA_PADRAO {
        match &corpo.valor {
            Value::Null => None,
            Value::String(id) if !id.is_empty() && id.len() <= 64 => Some(corpo.valor.clone()),
            _ => return Err(invalido("conta padrão deve ser o id de uma conta ou nulo")),
        }
    } else if chave == OCULTAR_VALORES_FEED {
        match &corpo.valor {
            Value::Bool(_) => Some(corpo.valor.clone()),
            _ => return Err(invalido("ocultar valores deve ser verdadeiro ou falso")),
        }
    } else {
        let Value::Array(itens) = &corpo.valor else { return Err(invalido("a ordem deve ser uma lista de ids")) };
        if itens.len() > MAXIMO_ITENS || !itens.iter().all(|i| i.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 64)) {
            return Err(invalido("lista de ids inválida"));
        }
        // Sem repetição: o primeiro vale.
        let mut vistos = std::collections::HashSet::new();
        Some(Value::Array(itens.iter().filter(|i| vistos.insert(i.as_str().unwrap_or_default().to_string())).cloned().collect()))
    };
    let gravou = state
        .db
        .with(move |conn| {
            if chave == CONTA_PADRAO {
                if let Some(Value::String(id)) = &valor {
                    let existe: Option<i64> = conn.query_row("SELECT 1 FROM conta WHERE id = ?1", [id], |r| r.get(0)).optional()?;
                    if existe.is_none() {
                        return Ok(false);
                    }
                }
            }
            match valor {
                Some(v) => conn.execute(
                    "INSERT INTO preferencia (usuario_id, chave, valor) VALUES (?1, ?2, ?3) \
                     ON CONFLICT(usuario_id, chave) DO UPDATE SET valor = excluded.valor, atualizado_em = datetime('now')",
                    rusqlite::params![usuario, chave, v.to_string()],
                )?,
                None => conn.execute("DELETE FROM preferencia WHERE usuario_id = ?1 AND chave = ?2", [&usuario, &chave])?,
            };
            Ok(true)
        })
        .await?;
    if !gravou {
        return Err(AppError::new(ErrorCode::AccountNotFound));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}
