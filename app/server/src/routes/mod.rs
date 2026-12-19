//! Montagem do roteador (seção 11) — base `/api/v1`, exceto `/health`. Toda
//! rota exige cookie de sessão válido (seção 11.1), exceto `/health` e
//! `/auth/*`.

pub mod anexos_comuns;
pub mod nota_versoes;
pub mod arquivos;
pub mod arquivos_problemas;
pub mod avatar;
pub mod busca;
pub mod canvas;
pub mod calendario;
pub mod captura;
pub mod equipes;
pub mod eventos;
pub mod icones;
pub mod inbox;
#[cfg(test)]
mod eventos_testes;
#[cfg(test)]
mod isolamento_testes;
#[cfg(test)]
mod feed_oculto_testes;
#[cfg(test)]
mod admin_testes;
#[cfg(test)]
mod tags_testes;
pub mod feed;
pub mod feed_oculto;
pub mod grafico;
pub mod health;
pub mod links;
pub mod links_titulo;
pub mod renomear;
pub mod media;
pub mod media_revisao;
pub mod metricas;
pub mod lixeira;
pub mod lixeira_arquivos;
pub mod nota_corpos;
pub mod notas;
pub mod notificacoes;
pub mod pagination;
pub mod pastas;
pub mod preferencias;
pub mod rotina;
pub mod seguro;
#[cfg(test)]
mod seguro_testes;
pub mod sync;
pub mod sync_problemas;
pub mod tags;
pub mod timeline;
pub mod tarefas;
pub mod tinta;
pub mod tarefas_serie;
pub mod vault_proxy;

use crate::middleware::auth_guard::exigir_sessao;
use crate::middleware::rate_limit::RateLimitLayer;
use crate::state::AppState;
use axum::middleware::from_fn_with_state;
use axum::routing::{delete, get, patch, post, put};
use axum::{extract::DefaultBodyLimit, Router};
use std::time::Duration;

/// Rotas sensíveis (login, recuperação) levam um limite mais rígido que o
/// global (seção 5.4).
fn rotas_auth_sensiveis() -> Router<AppState> {
    Router::new()
        .route("/auth/login", post(crate::auth::login))
        .route("/auth/refresh", post(crate::auth::refresh))
        .route("/auth/recuperar-senha", post(crate::auth::recuperar_senha))
        .layer(RateLimitLayer::new(10, Duration::from_secs(60)))
}

/// `/sync/dispositivos/parear/confirmar` (código de 6 dígitos) merece o
/// mesmo tipo de limite rígido — força-bruta viável sem ele (seção 5.4).
fn rotas_pareamento_sensiveis() -> Router<AppState> {
    Router::new()
        .route("/sync/dispositivos/parear/confirmar", post(sync::confirmar_pareamento))
        .layer(RateLimitLayer::new(10, Duration::from_secs(60)))
}

/// Retorno do OAuth do Google: chega sem cookie (é um redirect do navegador vindo do Google), então fica fora do
/// guard de sessão; quem identifica o usuário é o `state` de uso único. Limite rígido contra tentativa de adivinhar.
fn rotas_oauth_publicas() -> Router<AppState> {
    Router::new()
        .route("/calendario/callback/:provider", get(calendario::callback))
        .route("/calendario/retorno.css", get(calendario::retorno_css))
        .layer(RateLimitLayer::new(20, Duration::from_secs(60)))
}

/// Pedido de conexão do Claude (sem login: quem pede ainda não tem token). Criar pedido manda notificação, então o
/// limite é rígido; consultar é o MCP esperando a aprovação a cada 2 s durante 2 minutos (~60 consultas).
fn rotas_conexoes_publicas() -> Router<AppState> {
    Router::new()
        .route("/conexoes/pedido", post(crate::conexoes::pedir))
        .layer(RateLimitLayer::new(10, Duration::from_secs(60)))
        .merge(
            Router::new()
                .route("/conexoes/pedido/:id/token", post(crate::conexoes::consultar))
                .layer(RateLimitLayer::new(120, Duration::from_secs(60))),
        )
}

/// Senhas das pastas trancadas: tentar adivinhar (desbloquear, trocar, redefinir) leva o mesmo limite rígido do login.
fn rotas_seguro_sensiveis() -> Router<AppState> {
    Router::new()
        .route("/seguro/desbloquear", post(seguro::desbloquear))
        .route("/seguro/senha", post(seguro::trocar_senha))
        .route("/seguro/redefinir", post(seguro::redefinir))
        .layer(RateLimitLayer::new(10, Duration::from_secs(60)))
}

fn rotas_protegidas(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/me", get(crate::auth::perfil).patch(crate::auth::atualizar_perfil).delete(crate::conta::excluir_conta))
        .route("/me/senha", post(crate::auth::trocar_senha))
        .route("/me/metricas", get(metricas::obter))
        .route("/me/atividade", get(metricas::atividade))
        .route("/me/preferencias/calendario", get(preferencias::obter).patch(preferencias::atualizar))
        .route("/me/preferencias/aplicativo", get(preferencias::obter_aplicativo).put(preferencias::salvar_aplicativo))
        .route("/me/feed/ocultos", get(feed_oculto::listar).put(feed_oculto::alterar))
        .route("/me/aceites/termos", post(crate::auth::aceitar_termos))
        .route("/admin/usuarios", get(crate::admin::listar).post(crate::admin::criar))
        .route("/admin/usuarios/:id/redefinir-senha", post(crate::admin::redefinir_senha))
        .route("/admin/equipes", get(crate::admin::listar_equipes))
        .route("/admin/equipes/:id/membros", post(crate::admin::adicionar_membro))
        .route("/admin/equipes/:id/membros/:usuario_id", delete(crate::admin::remover_membro))
        .route("/me/export", get(crate::conta::exportar))
        .route("/me/restauracao/validar", post(crate::restauracao::validar).layer(DefaultBodyLimit::max(crate::restauracao::TAMANHO_MAXIMO_PACOTE_BYTES + 1024 * 1024)))
        .route("/me/restauracao/:token/aplicar", post(crate::restauracao::aplicar))
        .route("/me/restauracao/:token", delete(crate::restauracao::cancelar))
        .route("/me/importacao/validar", post(crate::importacao::validar).layer(DefaultBodyLimit::max(crate::importacao::TAMANHO_MAXIMO_BYTES + 1024 * 1024)))
        .route("/me/importacao/:token/aplicar", post(crate::importacao::aplicar))
        .route("/me/importacao/:token", delete(crate::importacao::cancelar))
        .route("/me/avatar", get(avatar::obter_meu).put(avatar::enviar).delete(avatar::remover).layer(DefaultBodyLimit::max(avatar::TAMANHO_MAXIMO_MULTIPART_AVATAR_BYTES)))
        .route("/usuarios/:id/avatar", get(avatar::obter_de_usuario))
        .route("/me/icones", get(icones::listar).post(icones::enviar).layer(DefaultBodyLimit::max(avatar::TAMANHO_MAXIMO_MULTIPART_AVATAR_BYTES)))
        .route("/me/icones/:id", get(icones::obter).delete(icones::remover))
        .route("/captura", post(captura::capturar))
        .route("/captura/campos-compativeis", get(captura::campos_compativeis))
        .route("/notas", get(notas::listar).post(notas::criar).layer(DefaultBodyLimit::max(notas::TAMANHO_MAXIMO_NOTA_BYTES)).layer(axum::middleware::map_response(notas::traduzir_413)))
        .route("/notas/importar", post(notas::importar))
        .route("/notas/:id", get(notas::obter).patch(notas::atualizar).delete(notas::excluir).layer(DefaultBodyLimit::max(notas::TAMANHO_MAXIMO_NOTA_BYTES)).layer(axum::middleware::map_response(notas::traduzir_413)))
        .route("/notas/:id/links", get(notas::links))
        .route("/notas/:id/versoes", get(nota_versoes::listar).post(nota_versoes::criar))
        .route("/notas/:id/versoes/:vid", get(nota_versoes::obter))
        .route("/notas/:id/versoes/:vid/restaurar", post(nota_versoes::restaurar))
        .route("/tarefas/:id/links", get(tarefas::links))
        .route("/notas/:id/renomear/previa", post(renomear::previa_nota))
        .route("/notas/:id/renomear", post(renomear::aplicar_nota))
        .route("/tarefas/:id/renomear/previa", post(renomear::previa_tarefa))
        .route("/tarefas/:id/renomear", post(renomear::aplicar_tarefa))
        .route("/renomeacoes/:id/desfazer", post(renomear::desfazer))
        .route("/links/resolver", post(links::resolver))
        .route("/links/sugestoes", get(links::sugestoes))
        .route("/links/pendentes", get(links::pendentes))
        .route("/links/titulos", post(links_titulo::titulos))
        .route("/notas/:id/tinta", get(tinta::obter).put(tinta::salvar).layer(DefaultBodyLimit::max(tinta::TAMANHO_MAXIMO_BYTES)))
        .route("/notas/:id/anexos", post(notas::enviar_anexo).layer(DefaultBodyLimit::max(anexos_comuns::TAMANHO_MAXIMO_MULTIPART_BYTES)))
        .route("/notas/:id/anexos/:nome_arquivo", get(notas::obter_anexo))
        // Axum limita multipart a 2 MB por padrão. A biblioteca aceita até
        // 120 MB (validado no handler), então a camada precisa comportar a
        // requisição completa antes de ela chegar ao `Multipart`.
        .route("/media", get(media::listar).post(media::enviar).layer(DefaultBodyLimit::max(anexos_comuns::TAMANHO_MAXIMO_MULTIPART_BYTES)))
        .route("/media/token", get(media::token_leitura))
        .route("/media/revisao", get(media_revisao::revisar))
        .route("/media/revisao/descartar", post(media_revisao::descartar))
        .route("/media/arquivo/*caminho", get(media::obter_arquivo).delete(media::excluir))
        .route("/lixeira", get(media::listar_lixeira))
        .route("/lixeira/:id/restaurar", post(media::restaurar))
        .route("/arquivos", get(arquivos::listar))
        .route("/arquivos/conteudo", get(arquivos::conteudo))
        .route("/arquivos/resumo", get(arquivos::resumo))
        .route("/arquivos/mover", post(arquivos::mover))
        .route("/arquivos/renomear", post(arquivos::renomear))
        .route("/arquivos/excluir", post(arquivos::excluir))
        .route("/arquivos/enviar", post(arquivos::enviar).layer(DefaultBodyLimit::max(anexos_comuns::TAMANHO_MAXIMO_MULTIPART_BYTES)))
        .route("/arquivos/problemas", get(arquivos_problemas::listar))
        .route("/arquivos/problemas/corrigir", post(arquivos_problemas::corrigir))
        .route("/inbox", get(inbox::listar).post(inbox::enviar).layer(DefaultBodyLimit::max(anexos_comuns::TAMANHO_MAXIMO_MULTIPART_BYTES)))
        .route("/inbox/:nome", get(inbox::baixar).delete(inbox::excluir))
        .route("/pastas", get(pastas::listar).post(pastas::criar).patch(pastas::renomear).delete(pastas::excluir))
        .route("/documentos/:hash", get(pastas::documento))
        .route("/tarefas", get(tarefas::listar).post(tarefas::criar))
        .route("/tarefas/:id", get(tarefas::obter).patch(tarefas::atualizar).delete(tarefas::excluir))
        .route("/tarefas/:id/status", patch(tarefas::atualizar_status))
        .route("/notas/:id/arquivada", patch(notas::arquivar))
        .route("/tarefas/:id/serie", get(tarefas_serie::obter).put(tarefas_serie::definir))
        .route("/tarefas/:id/serie/acao", post(tarefas_serie::acao))
        .route("/tarefas/:id/time-entries", get(tarefas::listar_time_entries).post(tarefas::criar_time_entry))
        .route("/tarefas/:id/time-entries/:entrada", patch(tarefas::atualizar_time_entry).delete(tarefas::excluir_time_entry))
        .route("/tarefas/:id/anexos", post(tarefas::enviar_anexo).layer(DefaultBodyLimit::max(anexos_comuns::TAMANHO_MAXIMO_MULTIPART_BYTES)))
        .route("/tarefas/:id/anexos/:nome_arquivo", get(tarefas::obter_anexo))
        .route("/eventos", get(eventos::listar).post(eventos::criar))
        .route("/eventos/tempo", get(eventos::tempo))
        .route("/eventos/categorias", get(eventos::listar_categorias).post(eventos::criar_categoria))
        .route("/eventos/categorias/:id", patch(eventos::atualizar_categoria).delete(eventos::excluir_categoria))
        .route("/eventos/:id", get(eventos::obter).patch(eventos::atualizar).delete(eventos::excluir))
        .route("/eventos/:id/vinculos", axum::routing::put(eventos::definir_vinculos))
        .route("/eventos/:id/ocorrencias", patch(eventos::atualizar_ocorrencia).delete(eventos::cancelar_ocorrencia))
        .route("/tarefas/:id/eventos", get(eventos::da_tarefa))
        .route("/notas/:id/eventos", get(eventos::da_nota))
        .route("/timeline/atividade", get(timeline::atividade))
        .route("/agenda/capacidade", get(tarefas::capacidade))
        .route("/agenda/blocos", get(tarefas::listar_blocos))
        .route("/feed", get(feed::obter))
        .route("/busca", get(busca::buscar))
        .route("/tags", get(tags::listar).patch(tags::renomear).delete(tags::remover))
        .route("/tags/mesclar", post(tags::mesclar))
        .route("/tags/cor", put(tags::definir_cor))
        .route("/grafico", get(grafico::obter))
        .route("/grafico/vizinhanca", get(grafico::vizinhanca))
        .route("/canvas/layout", get(canvas::obter_layout).put(canvas::salvar_layout).delete(canvas::apagar_layout))
        .route("/canvas/conectar", post(canvas::conectar))
        .route("/canvas/desconectar", post(canvas::desconectar))
        .route("/rotina/blocos", get(rotina::listar).post(rotina::criar))
        .route("/rotina/blocos/:id", patch(rotina::atualizar).delete(rotina::excluir))
        .route("/equipes", get(equipes::listar_minhas).post(equipes::criar))
        .route("/equipes/:id", get(equipes::obter).patch(equipes::atualizar).delete(equipes::excluir))
        .route("/equipes/:id/avatar", get(equipes::obter_avatar).put(equipes::enviar_avatar).delete(equipes::remover_avatar).layer(DefaultBodyLimit::max(avatar::TAMANHO_MAXIMO_MULTIPART_AVATAR_BYTES)))
        .route("/equipes/:id/membros", get(equipes::listar_membros))
        .route("/equipes/:id/membros/:usuario_id", patch(equipes::trocar_cargo).delete(equipes::remover_membro))
        .route("/equipes/:id/sair", post(equipes::sair))
        .route("/equipes/:id/transferir", post(equipes::transferir_propriedade))
        .route("/equipes/:id/convites", get(equipes::listar_convites).post(equipes::criar_convite))
        .route("/equipes/:id/convites/:convite_id", delete(equipes::revogar_convite))
        .route("/convites/:codigo/aceitar", post(equipes::aceitar_convite))
        .route("/notificacoes", get(notificacoes::listar))
        .route("/notificacoes/nao-lidas", get(notificacoes::nao_lidas))
        .route("/notificacoes/preferencias", get(notificacoes::listar_preferencias))
        .route("/notificacoes/preferencias/:categoria", patch(notificacoes::atualizar_preferencia))
        .route("/notificacoes/:id/lida", patch(notificacoes::marcar_lida))
        .route("/notificacoes/marcar-todas-lidas", post(notificacoes::marcar_todas_lidas))
        .route("/notificacoes/aparelho", put(notificacoes::registrar_aparelho))
        .route("/sync/status", get(sync::status))
        .route("/sync/dispositivos", get(sync::listar_dispositivos))
        .route("/sync/dispositivos/parear", post(sync::parear))
        .merge(rotas_pareamento_sensiveis())
        .route("/sync/dispositivos/:id", patch(sync::atualizar_dispositivo).delete(sync::excluir_dispositivo))
        .route("/sync/config", patch(sync::atualizar_config))
        .route("/sync/problemas", get(sync_problemas::listar))
        .route("/sync/problemas/tentar-novamente", post(sync_problemas::tentar_todos))
        .route("/sync/problemas/:id/acao", post(sync_problemas::acao))
        .route("/sync/dispositivos/:id/push", patch(sync::atualizar_push))
        .route("/calendario/config", get(calendario::config))
        .route("/calendario/conectar/:provider", get(calendario::conectar))
        .route("/calendario/sincronizar", post(calendario::sincronizar))
        .route("/calendario/:provider", delete(calendario::desconectar))
        .route("/seguro/status", get(seguro::status))
        .route("/seguro/configurar", post(seguro::configurar))
        .route("/seguro/trancar", post(seguro::trancar))
        .route("/seguro/manter", post(seguro::manter))
        .route("/seguro/config", patch(seguro::atualizar_config))
        .route("/seguro/pastas", post(seguro::trancar_pasta).delete(seguro::destrancar_pasta))
        .merge(rotas_seguro_sensiveis())
        .route("/conexoes", get(crate::conexoes::listar))
        .route("/conexoes/atual", get(crate::conexoes::atual))
        .route("/conexoes/pendentes", get(crate::conexoes::pendentes))
        .route("/conexoes/:id", delete(crate::conexoes::revogar))
        .merge(
            Router::new()
                .route("/conexoes/pedido/:id/aprovar", post(crate::conexoes::aprovar))
                .route("/conexoes/pedido/:id/negar", post(crate::conexoes::negar))
                .layer(RateLimitLayer::new(20, Duration::from_secs(60))),
        )
        .route("/vault/*resto", axum::routing::any(vault_proxy::encaminhar).layer(DefaultBodyLimit::max(vault_proxy::LIMITE_CORPO_BYTES)))
        .route_layer(from_fn_with_state(state, exigir_sessao))
}

pub fn montar(state: AppState) -> Router {
    let v1 = Router::new()
        .route("/auth/status", get(crate::auth::status))
        .route("/auth/registrar", post(crate::auth::registrar))
        .route("/auth/logout", post(crate::auth::logout))
        .merge(rotas_auth_sensiveis())
        .merge(rotas_oauth_publicas())
        .merge(rotas_conexoes_publicas())
        .merge(rotas_protegidas(state.clone()))
        .fallback(|| async {
            (axum::http::StatusCode::NOT_FOUND, axum::Json(serde_json::json!({
                "error": "NOT_FOUND",
                "message": "Esta operação não está disponível no servidor Ecos. Atualize o servidor e tente novamente."
            })))
        });

    Router::new()
        .route("/health", get(health::liveness))
        .route("/health/ready", get(health::readiness))
        .nest("/api/v1", v1)
        // Mede só rotas casadas (rótulo = padrão da rota). `/metrics` entra depois, para não se medir a si mesmo.
        .route_layer(axum::middleware::from_fn(crate::observabilidade::medir))
        .route("/metrics", get(crate::observabilidade::exportar))
        .with_state(state)
}
