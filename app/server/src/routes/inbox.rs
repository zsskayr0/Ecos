//! Inbox: arquivos à espera de virar nota ou tarefa. Ficam em `.ecos_app/Inbox/` no espaço pessoal, fora do
//! índice, do explorador e das listas; o conteúdo é guardado como chegou. Quem converte é o cliente (pelas rotas
//! de nota, tarefa e anexo), que só então apaga o arquivo daqui.

use axum::extract::{Path, State};
use axum::http::header;
use axum::{Extension, Json};
use ecos_core::{naming, ErrorCode};
use std::path::PathBuf;

use crate::error::{AppError, AppResult, CampoInvalido};
use crate::middleware::auth_guard::UsuarioAutenticado;
use crate::routes::anexos_comuns::TAMANHO_MAXIMO_BYTES;
use crate::state::AppState;

const DIR: &str = ".ecos_app/Inbox";

async fn pasta(state: &AppState, usuario_id: &str) -> AppResult<PathBuf> {
    crate::espacos::raiz(state, &crate::espacos::fisica("pessoal", usuario_id), DIR).await
}

fn nome_valido(nome: &str) -> bool {
    crate::espacos::nome_de_arquivo_seguro(nome) && !nome.starts_with('.')
}

async fn caminho(state: &AppState, usuario_id: &str, nome: &str) -> AppResult<PathBuf> {
    if !nome_valido(nome) {
        return Err(AppError::new(ErrorCode::NotFound));
    }
    let arquivo = pasta(state, usuario_id).await?.join(nome);
    if !arquivo.is_file() {
        return Err(AppError::new(ErrorCode::NotFound));
    }
    Ok(arquivo)
}

pub async fn listar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>) -> AppResult<Json<serde_json::Value>> {
    let mut itens = Vec::new();
    for entrada in std::fs::read_dir(pasta(&state, &usuario.0).await?)?.flatten() {
        let nome = entrada.file_name().to_string_lossy().to_string();
        let Ok(meta) = entrada.metadata() else { continue };
        if !meta.is_file() || !nome_valido(&nome) {
            continue;
        }
        let chegou: chrono::DateTime<chrono::Utc> = meta.modified().map(Into::into).unwrap_or_else(|_| chrono::Utc::now());
        itens.push((chegou, nome, meta.len()));
    }
    itens.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let itens: Vec<_> = itens.into_iter().map(|(chegou, nome, bytes)| serde_json::json!({ "nome": nome, "bytes": bytes, "chegou_em": chegou })).collect();
    Ok(Json(serde_json::json!({ "itens": itens })))
}

pub async fn enviar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, mut multipart: axum::extract::Multipart) -> AppResult<Json<serde_json::Value>> {
    let campo = multipart
        .next_field()
        .await
        .map_err(|_| AppError::new(ErrorCode::ValidationError).with_message("O envio do arquivo está incompleto. Tente de novo."))?
        .filter(|c| c.name() == Some("arquivo"))
        .ok_or_else(|| AppError::new(ErrorCode::ValidationError).with_message("Nenhum arquivo foi enviado."))?;
    let original = campo.file_name().unwrap_or("arquivo").to_string();
    let nome = naming::sanitizar_nome_arquivo(original.rsplit(['/', '\\']).next().unwrap_or(&original));
    if !nome_valido(&nome) {
        return Err(AppError::validation(vec![CampoInvalido { campo: "arquivo".into(), motivo: "nome de arquivo não aceito".into() }]));
    }
    let bytes = campo.bytes().await.map_err(|_| AppError::new(ErrorCode::ValidationError).with_message("O envio foi interrompido ou passou de 120 MB."))?;
    if bytes.len() > TAMANHO_MAXIMO_BYTES {
        return Err(AppError::validation(vec![CampoInvalido { campo: "arquivo".into(), motivo: "maior que 120 MB".into() }]));
    }

    let dir = pasta(&state, &usuario.0).await?;
    let (base, ext) = match nome.rsplit_once('.') {
        Some((b, e)) if !b.is_empty() && !e.is_empty() => (b.to_string(), format!(".{e}")),
        _ => (nome.clone(), String::new()),
    };
    // `create_new`: nome repetido ganha " (2)" e nada é sobrescrito.
    let mut final_nome = nome.clone();
    let mut contador = 2u32;
    loop {
        let destino = dir.join(&final_nome);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&destino) {
            Ok(mut arquivo) => {
                use std::io::Write;
                if let Err(err) = arquivo.write_all(&bytes) {
                    let _ = std::fs::remove_file(&destino);
                    tracing::error!(error = %err, "falha ao gravar arquivo no Inbox");
                    return Err(AppError::new(ErrorCode::InternalError).with_message("Não foi possível guardar o arquivo. Verifique o espaço em disco e tente de novo."));
                }
                break;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                final_nome = format!("{base} ({contador}){ext}");
                contador += 1;
            }
            Err(err) => return Err(err.into()),
        }
    }
    Ok(Json(serde_json::json!({ "nome": final_nome })))
}

/// Sempre como download: o conteúdo é de fora e não deve ser interpretado pelo navegador.
pub async fn baixar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(nome): Path<String>) -> AppResult<([(header::HeaderName, &'static str); 2], Vec<u8>)> {
    let arquivo = caminho(&state, &usuario.0, &nome).await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream"), (header::CONTENT_DISPOSITION, "attachment")], std::fs::read(arquivo)?))
}

pub async fn excluir(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, Path(nome): Path<String>) -> AppResult<Json<serde_json::Value>> {
    std::fs::remove_file(caminho(&state, &usuario.0, &nome).await?)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
