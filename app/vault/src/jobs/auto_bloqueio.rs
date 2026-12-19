//! Tranca sozinho o Cofre que ficou aberto sem uso além do limite escolhido (padrão 4h, ver
//! `preferencias::AUTO_BLOQUEIO_HORAS`). "Uso" é um pedido HTTP de uma pessoa (app ou conexão do Claude), anotado
//! no middleware de escopo; os jobs (backup, recorrências) não contam, senão o Cofre nunca trancaria.

use crate::state::AppState;
use std::time::Duration;

const INTERVALO: Duration = Duration::from_secs(60);

pub fn iniciar(state: AppState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(INTERVALO).await;
            for usuario in verificar(&state).await {
                tracing::info!(usuario = %usuario, "Cofre trancado por inatividade");
            }
        }
    });
}

/// Tranca quem passou do limite; devolve quem foi trancado.
pub(crate) async fn verificar(state: &AppState) -> Vec<String> {
    let mut trancados = Vec::new();
    for usuario in state.db.usuarios_destrancados() {
        let Some(ocioso) = state.db.ocioso_ha(&usuario) else { continue };
        let dono = usuario.clone();
        let horas = crate::db::USUARIO
            .scope(usuario.clone(), state.db.with(move |c| crate::routes::preferencias::auto_bloqueio_horas(c, &dono)))
            .await
            .unwrap_or(crate::routes::preferencias::AUTO_BLOQUEIO_PADRAO_HORAS);
        if ocioso >= Duration::from_secs(horas * 3600) {
            state.db.trancar_usuario(&usuario);
            trancados.push(usuario);
        }
    }
    trancados
}

#[cfg(test)]
mod testes {
    use super::verificar;
    use crate::{config::Config, db::{VaultDb, USUARIO}, routes, state::AppState};
    use axum::{body::Body, http::{Request, StatusCode}};
    use ecos_core::new_id;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::Service;

    const HORA: Duration = Duration::from_secs(3600);

    fn estado() -> (AppState, std::path::PathBuf) {
        let raiz = std::env::temp_dir().join(format!("ecos-auto-bloqueio-{}", new_id()));
        let config = Arc::new(Config { porta: 0, db_path: raiz.join("vault/ecos-vault.db"), meta_path: raiz.join("vault/ecos-vault.meta.json"), backups_dir: raiz.join("backups") });
        std::fs::create_dir_all(raiz.join("vault")).unwrap();
        (AppState { db: VaultDb::trancado(), config }, raiz)
    }

    fn destrancar(state: &AppState, raiz: &std::path::Path, usuario: &str) {
        USUARIO.sync_scope(usuario.to_string(), || state.db.destrancar(&raiz.join(format!("{usuario}.db")), &"ab".repeat(32), &raiz.join("backups"), None)).unwrap();
    }

    async fn pedir(state: &AppState, metodo: &str, caminho: &str, corpo: Option<serde_json::Value>) -> StatusCode {
        let mut app = routes::montar(state.clone());
        let mut req = Request::builder().method(metodo).uri(caminho).header("x-ecos-usuario", "ana");
        let body = match corpo {
            Some(c) => { req = req.header("content-type", "application/json"); Body::from(c.to_string()) }
            None => Body::empty(),
        };
        app.call(req.body(body).unwrap()).await.unwrap().status()
    }

    #[tokio::test]
    async fn tranca_so_depois_do_limite_e_o_limite_e_escolhido_pelo_dono() {
        let (state, raiz) = estado();
        destrancar(&state, &raiz, "ana");
        destrancar(&state, &raiz, "bia");

        state.db.fingir_ultimo_uso("ana", 3 * HORA);
        state.db.fingir_ultimo_uso("bia", 5 * HORA);
        assert_eq!(verificar(&state).await, vec!["bia".to_string()], "padrão de 4h: 3h fica aberto, 5h tranca");
        assert!(state.db.ocioso_ha("bia").is_none(), "bia trancado");
        assert!(state.db.ocioso_ha("ana").is_some(), "ana segue aberta");

        assert_eq!(pedir(&state, "PUT", "/vault/preferencias/auto_bloqueio_horas", Some(serde_json::json!({ "valor": 3 }))).await, StatusCode::UNPROCESSABLE_ENTITY, "só 1, 2, 4, 8 ou 24");
        assert_eq!(pedir(&state, "PUT", "/vault/preferencias/auto_bloqueio_horas", Some(serde_json::json!({ "valor": 2 }))).await, StatusCode::OK);
        state.db.fingir_ultimo_uso("ana", 3 * HORA);
        assert_eq!(verificar(&state).await, vec!["ana".to_string()], "com limite de 2h, 3h sem uso tranca");
        let _ = std::fs::remove_dir_all(&raiz);
    }

    #[tokio::test]
    async fn pedido_de_uma_pessoa_renova_o_prazo_mas_a_consulta_de_status_nao() {
        let (state, raiz) = estado();
        destrancar(&state, &raiz, "ana");
        state.db.fingir_ultimo_uso("ana", 5 * HORA);
        assert_eq!(pedir(&state, "GET", "/vault/config", None).await, StatusCode::OK);
        assert!(state.db.ocioso_ha("ana").unwrap() >= 5 * HORA, "a tela consultando o status não conta como uso");
        assert_eq!(pedir(&state, "GET", "/vault/contas", None).await, StatusCode::OK);
        assert!(state.db.ocioso_ha("ana").unwrap() < Duration::from_secs(60), "usar o Cofre renova o prazo");
        assert!(verificar(&state).await.is_empty());
        let _ = std::fs::remove_dir_all(&raiz);
    }
}
