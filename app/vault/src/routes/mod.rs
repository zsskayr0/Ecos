//! Rotas do Cofre (seção 11.14). Sem `/api/v1` — este serviço só é
//! alcançado pelo `ecos-app` na rede interna (seção 2), que já normaliza o
//! prefixo antes de repassar (`routes::vault_proxy` no outro crate).

pub mod ativacao;
pub mod backup;
pub mod beneficiarios;
pub mod categorias;
pub mod comprovantes;
pub mod contas;
pub mod health;
pub mod mensalidades;
#[cfg(test)]
mod mensalidades_testes;
#[cfg(test)]
mod isolamento_testes;
pub mod pendencias;
pub mod preferencias;
pub mod busca;
pub mod recorrencias;
pub mod reset;
pub mod transacoes;
mod valores_padrao;
pub mod fechamento;
pub mod pacote;
pub mod resumo_pdf;
pub mod financeiro;
pub mod fluxo;
pub mod formas_pagamento;
pub mod migracao_nexus;
#[cfg(test)]
mod migracao_nexus_testes;
#[cfg(test)]
mod formas_pagamento_testes;

use crate::db::{id_de_usuario_valido, AUTOR, USUARIO};
use crate::error::AppError;
use crate::state::AppState;
use axum::extract::{Request, State};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use ecos_core::ErrorCode;

/// Cabeçalho interno com o id do usuário autenticado pelo `ecos-app` (que o define do zero a cada chamada:
/// nada que venha do cliente chega até aqui). Este serviço só é alcançável na rede interna.
pub const CABECALHO_USUARIO: &str = "x-ecos-usuario";
/// `1` quando o `ecos-app` diz que este usuário é o dono do cofre único das versões anteriores.
pub const CABECALHO_DONO_LEGADO: &str = "x-ecos-dono-legado";
/// Id da pessoa que de fato fez o pedido (no Cofre de equipe `x-ecos-usuario` é a equipe). Define o `criado_por`.
pub const CABECALHO_AUTOR: &str = "x-ecos-autor";

/// Toda rota `/vault/*` roda no escopo de um usuário: sem cabeçalho válido, 401 (falha fechada).
async fn escopo_de_usuario(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let usuario = req.headers().get(CABECALHO_USUARIO).and_then(|v| v.to_str().ok()).map(str::to_string).filter(|u| id_de_usuario_valido(u));
    let Some(usuario) = usuario else { return AppError::new(ErrorCode::Unauthorized).into_response() };
    if req.headers().get(CABECALHO_DONO_LEGADO).and_then(|v| v.to_str().ok()) == Some("1") {
        if let Err(err) = state.config.adotar_cofre_legado(&usuario) {
            tracing::error!(error = %err, "não foi possível atribuir o cofre anterior ao primeiro usuário");
            return AppError::new(ErrorCode::InternalError).into_response();
        }
    }
    let autor = req.headers().get(CABECALHO_AUTOR).and_then(|v| v.to_str().ok()).map(str::to_string).filter(|a| id_de_usuario_valido(a)).unwrap_or_else(|| usuario.clone());
    let inicio = std::time::Instant::now();
    // Relógio do trancamento por inatividade: qualquer pedido conta como uso, menos a consulta de status
    // (`GET /vault/config`), que as telas fazem sozinhas e manteria o Cofre aberto para sempre.
    let conta_como_uso = !(req.method() == axum::http::Method::GET && req.uri().path() == "/vault/config");
    let db = state.db.clone();
    let mut response = USUARIO
        .scope(usuario, AUTOR.scope(autor, async move {
            let resposta = next.run(req).await;
            if conta_como_uso {
                db.registrar_uso();
            }
            resposta
        }))
        .await;
    tracing::info!(status = response.status().as_u16(), duracao_ms = inicio.elapsed().as_millis() as u64, "requisição do cofre concluída");
    response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store, private"));
    response
}

pub fn montar(state: AppState) -> Router {
    Router::new()
        .route("/vault/ativar", post(ativacao::ativar))
        .route("/vault/desbloquear", post(ativacao::desbloquear))
        .route("/vault/bloquear", post(ativacao::bloquear))
        .route("/vault/config", get(ativacao::config))
        .route("/vault/contas", get(contas::listar).post(contas::criar))
        .route("/vault/contas/:id", patch(contas::atualizar).delete(contas::excluir))
        .route("/vault/contas/:id/uso", get(contas::uso))
        .route("/vault/categorias", get(categorias::listar).post(categorias::criar))
        .route("/vault/categorias/sugestao", get(categorias::sugestao))
        .route("/vault/categorias/:id", patch(categorias::atualizar).delete(categorias::excluir))
        .route("/vault/categorias/:id/uso", get(categorias::uso))
        .route("/vault/formas-pagamento", get(formas_pagamento::listar).post(formas_pagamento::criar))
        .route("/vault/formas-pagamento/:codigo", patch(formas_pagamento::atualizar).delete(formas_pagamento::excluir))
        .route("/vault/formas-pagamento/:codigo/uso", get(formas_pagamento::uso))
        .route("/vault/beneficiarios", get(beneficiarios::listar).post(beneficiarios::criar_ou_encontrar))
        .route("/vault/beneficiarios/mesclar", post(beneficiarios::mesclar))
        .route("/vault/beneficiarios/:id", patch(beneficiarios::renomear))
        .route("/vault/preferencias", get(preferencias::obter))
        .route("/vault/preferencias/:chave", put(preferencias::salvar))
        .route("/vault/busca", get(busca::buscar))
        .route("/vault/painel", get(financeiro::painel))
        .route("/vault/fechamento", get(fechamento::obter))
        .route("/vault/fechamento/conferencia", put(fechamento::conferir))
        .route("/vault/fechamento/lucros", put(fechamento::definir_lucros))
        .route("/vault/fechamento/abertura", put(fechamento::definir_abertura))
        .route("/vault/fechamento/transferencias", put(fechamento::definir_transferencias))
        .route("/vault/fechamento/contas", put(fechamento::definir_contas))
        .route("/vault/fechamento/lancamentos", get(fechamento::obter_lancamentos))
        .route("/vault/fechamento/pacote", get(pacote::obter))
        .route("/vault/fechamento/resumo.pdf", get(resumo_pdf::obter))
        .route("/vault/fechamento/config", get(fechamento::configuracao))
        .route("/vault/financeiro/importar", post(financeiro::importar))
        .route("/vault/financeiro/exportar", get(financeiro::exportar))
        .route("/vault/financeiro/lote", post(financeiro::lote))
        .route("/vault/fluxo/ocorrencias", get(fluxo::listar))
        .route("/vault/recorrencias/:id/concluir", post(fluxo::concluir))
        .route("/vault/transacoes/:id/data", patch(fluxo::reagendar))
        .route("/vault/transacoes", get(transacoes::listar).post(transacoes::criar))
        .route("/vault/transacoes/excluir-em-lote", post(transacoes::excluir_em_lote))
        .route("/vault/transacoes/captura-foto", post(transacoes::captura_foto))
        .route("/vault/transacoes/:id", get(transacoes::obter).patch(transacoes::atualizar).delete(transacoes::excluir))
        .route("/vault/transacoes/:id/status", patch(transacoes::atualizar_status))
        .route("/vault/transacoes/:id/anexos", get(transacoes::listar_anexos).post(transacoes::upload_anexo))
        .route("/vault/anexos/:id", patch(transacoes::reclassificar_anexo).delete(transacoes::excluir_anexo))
        .route("/vault/anexos/:id/conteudo", get(comprovantes::conteudo_anexo))
        .route("/vault/comprovantes", get(comprovantes::listar).post(comprovantes::receber))
        .route("/vault/comprovantes/rascunhos", get(comprovantes::listar_rascunhos))
        .route("/vault/anexos/:id/miniatura", get(comprovantes::miniatura_anexo))
        .route("/vault/comprovantes/rascunhos/:id", get(comprovantes::obter_rascunho).delete(comprovantes::descartar))
        .route("/vault/comprovantes/rascunhos/:id/miniatura", get(comprovantes::miniatura_rascunho))
        .route("/vault/comprovantes/rascunhos/:id/reprocessar", post(comprovantes::reprocessar))
        .route("/vault/comprovantes/rascunhos/:id/conteudo", get(comprovantes::conteudo_rascunho))
        .route("/vault/comprovantes/rascunhos/:id/confirmar", post(comprovantes::confirmar))
        .route("/vault/recorrencias/ocorrencias", get(fluxo::listar_completas))
        .route("/vault/recorrencias", get(recorrencias::listar).post(recorrencias::criar))
        .route("/vault/recorrencias/:id", get(recorrencias::obter).patch(recorrencias::atualizar).delete(recorrencias::excluir))
        .route("/vault/recorrencias/:id/duplicar", post(recorrencias::duplicar))
        .route("/vault/recorrencias/:id/exclusoes", post(recorrencias::adicionar_exclusao))
        .route("/vault/recorrencias/:id/encerrar-a-partir", post(recorrencias::encerrar_a_partir))
        // As rotas fixas (`candidatas`, `previsto-recebido`, `reajustes/:id`) convivem com `/:recorrencia_id`: o
        // roteador dá prioridade ao trecho literal.
        .route("/vault/mensalidades", get(mensalidades::listar))
        .route("/vault/mensalidades/candidatas", get(mensalidades::listar_candidatas))
        .route("/vault/mensalidades/previsto-recebido", get(mensalidades::listar_previsto_recebido))
        .route("/vault/mensalidades/reajustes/:id", delete(mensalidades::excluir_reajuste))
        .route("/vault/mensalidades/:recorrencia_id", get(mensalidades::obter).put(mensalidades::salvar).delete(mensalidades::excluir))
        .route("/vault/mensalidades/:recorrencia_id/reajustes", post(mensalidades::criar_reajuste))
        .route("/vault/pendencias", get(pendencias::listar).post(pendencias::criar))
        .route("/vault/pendencias/:id", delete(pendencias::excluir))
        .route("/vault/pendencias/:id/converter", post(pendencias::converter))
        .route("/vault/backup/config", get(backup::config).patch(backup::atualizar_config))
        .route("/vault/backup/historico", get(backup::historico))
        .route("/vault/backup/exportar", post(backup::exportar))
        .route("/vault/backup/exportar-csv", post(backup::exportar_csv))
        .route("/vault/migracao/nexus", post(migracao_nexus::nexus))
        .route("/vault/reset", post(reset::reset))
        .route("/vault/excluir", post(reset::excluir_cofre))
        .layer(axum::extract::DefaultBodyLimit::max(crate::arquivo::LIMITE_CORPO_UPLOAD_BYTES))
        .layer(middleware::from_fn_with_state(state.clone(), escopo_de_usuario))
        // Fora do escopo de usuário: é o liveness do container.
        .route("/health", get(health::liveness))
        .with_state(state)
}
