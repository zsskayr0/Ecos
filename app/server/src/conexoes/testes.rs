use super::*;
use crate::{config::{Ambiente, Config}, db::IndexDb};
use axum::{body::{to_bytes, Body}, http::{Request, StatusCode}, routing::any, Router};
use std::sync::Arc;
use tower::Service;

/// Cofre de mentira: `desbloquear` aceita só a senha "certa" (a do Cofre pessoal) ou "da-equipe" (a do Cofre de
/// uma equipe, dono `eq_…`); o resto responde 200.
async fn cofre_falso(req: axum::extract::Request) -> axum::response::Response {
    use axum::response::IntoResponse;
    let caminho = req.uri().path().to_string();
    let dono = req.headers().get(crate::routes::vault_proxy::CABECALHO_USUARIO).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let corpo = to_bytes(req.into_body(), 1 << 20).await.unwrap_or_default();
    if caminho == "/vault/desbloquear" {
        let json: serde_json::Value = serde_json::from_slice(&corpo).unwrap_or_default();
        let certa = if dono.starts_with("eq_") { "da-equipe" } else { "certa" };
        if json["senha"] != certa {
            return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({ "error": "INVALID_CREDENTIALS", "message": "Senha do Cofre incorreta." }))).into_response();
        }
    }
    Json(serde_json::json!({ "ok": true, "caminho": caminho })).into_response()
}

struct Ambiente_ {
    app: Router,
    state: AppState,
    segredo: Vec<u8>,
    uid: String,
    nome: String,
    temp: std::path::PathBuf,
}

async fn montar() -> Ambiente_ {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, Router::new().fallback(any(cofre_falso))).await.unwrap() });
    let temp = std::env::temp_dir().join(format!("ecos-conexoes-{}", ecos_core::new_id()));
    std::fs::create_dir_all(&temp).unwrap();
    let segredo = b"segredo-efemero-exclusivo-do-teste-de-conexoes".to_vec();
    let state = AppState {
        db: IndexDb::open(&temp.join("index.db")).unwrap(),
        config: Arc::new(Config {
            ambiente: Ambiente::Desenvolvimento, porta: 0, notes_root: temp.clone(), index_db_path: temp.join("index.db"),
            vault_enabled: true, vault_internal_url: url, session_secret: segredo.clone(), ranking_interval_secs: 300,
            static_dir: None, cookie_secure: false, google: None,
        }),
        http: reqwest::Client::new(),
        pareamentos: Arc::new(std::sync::Mutex::new(Default::default())),
    };
    // Ids e nomes únicos: o registro de pedidos é global ao processo e os testes rodam em paralelo.
    let uid = ecos_core::new_id();
    let nome = format!("u{}", uid.to_lowercase());
    {
        let (uid, nome) = (uid.clone(), nome.clone());
        state.db.with(move |c| c.execute("INSERT INTO usuario (id, nome_usuario, senha_hash, recovery_key_hash, criado_em) VALUES (?1, ?2, 'x', 'x', '2026-01-01')", [&uid, &nome])).await.unwrap();
    }
    Ambiente_ { app: crate::routes::montar(state.clone()), state, segredo, uid, nome, temp }
}

impl Ambiente_ {
    async fn chamar(&self, metodo: &str, caminho: &str, bearer: Option<&str>, corpo: Option<serde_json::Value>) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder().method(metodo).uri(format!("/api/v1{caminho}"));
        if let Some(b) = bearer {
            req = req.header("authorization", format!("Bearer {b}"));
        }
        let body = match corpo {
            Some(c) => {
                req = req.header("content-type", "application/json");
                Body::from(c.to_string())
            }
            None => Body::empty(),
        };
        let r = self.app.clone().call(req.body(body).unwrap()).await.unwrap();
        let st = r.status();
        (st, serde_json::from_slice(&to_bytes(r.into_body(), 1 << 20).await.unwrap()).unwrap_or_default())
    }

    fn sessao(&self) -> String {
        session::emitir_access_token(&self.uid, &self.segredo).unwrap()
    }

    async fn pedir(&self) -> serde_json::Value {
        let (st, v) = self.chamar("POST", "/conexoes/pedido", None, Some(serde_json::json!({ "usuario": self.nome.to_uppercase(), "origem": "nuvem", "nome": "Claude Code" }))).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        v
    }

    async fn consultar(&self, pedido: &serde_json::Value) -> serde_json::Value {
        let id = pedido["pedido_id"].as_str().unwrap();
        self.chamar("POST", &format!("/conexoes/pedido/{id}/token"), None, Some(serde_json::json!({ "segredo": pedido["segredo"] }))).await.1
    }

    async fn aprovar(&self, pedido: &serde_json::Value, codigo: &str, extra: serde_json::Value) -> (StatusCode, serde_json::Value) {
        let id = pedido["pedido_id"].as_str().unwrap();
        let mut corpo = serde_json::json!({ "codigo": codigo });
        if let (Some(c), Some(e)) = (corpo.as_object_mut(), extra.as_object()) {
            c.extend(e.clone());
        }
        self.chamar("POST", &format!("/conexoes/pedido/{id}/aprovar"), Some(&self.sessao()), Some(corpo)).await
    }

    async fn conectar(&self) -> String {
        let p = self.pedir().await;
        let (st, v) = self.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({})).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        self.consultar(&p).await["token"].as_str().unwrap().to_string()
    }
}

impl Drop for Ambiente_ {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.temp);
    }
}

#[tokio::test]
async fn fluxo_completo_do_pedido_ao_token_entregue_uma_vez() {
    let a = montar().await;
    let p = a.pedir().await;
    let codigo = p["codigo"].as_str().unwrap();
    assert_eq!(codigo.len(), 8, "XXX-XXXX");
    let expira = DateTime::parse_from_rfc3339(p["expira_em"].as_str().unwrap()).unwrap().with_timezone(&Utc);
    let validade = (expira - Utc::now()).num_seconds();
    assert!((115..=120).contains(&validade), "o código vale 2 minutos, não {validade}s");

    // A pessoa vê o pedido no aparelho, com o código, e recebe a notificação.
    let (st, pend) = a.chamar("GET", "/conexoes/pendentes", Some(&a.sessao()), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pend["items"][0]["id"], p["pedido_id"]);
    assert!(pend["items"][0]["codigo"].is_null(), "o aparelho não recebe o código: a pessoa digita o que o Claude mostrou");
    assert_eq!(pend["items"][0]["origem"], "nuvem");
    let uid = a.uid.clone();
    let avisos: i64 = a.state.db.with(move |c| c.query_row("SELECT COUNT(*) FROM notificacao WHERE usuario_id = ?1 AND categoria = 'conexoes'", [&uid], |r| r.get(0))).await.unwrap();
    assert_eq!(avisos, 1);

    assert_eq!(a.consultar(&p).await["estado"], "pendente");
    assert_eq!(a.chamar("POST", &format!("/conexoes/pedido/{}/token", p["pedido_id"].as_str().unwrap()), None, Some(serde_json::json!({ "segredo": "outro" }))).await.1["estado"], "vencido", "sem o segredo do pedido não se descobre nada");

    let (st, _) = a.aprovar(&p, "AAA-AAAA", serde_json::json!({})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "código errado não aprova");
    let (st, _) = a.aprovar(&p, codigo, serde_json::json!({ "validade_horas": 48 })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "só 1, 8 ou 24 horas");
    // Minúsculas e sem traço também valem.
    let (st, v) = a.aprovar(&p, &codigo.replace('-', " ").to_lowercase(), serde_json::json!({ "validade_horas": 8 })).await;
    assert_eq!(st, StatusCode::OK, "{v}");

    let entregue = a.consultar(&p).await;
    assert_eq!(entregue["estado"], "aprovado");
    assert_eq!(entregue["validade_horas"], 8);
    let token = entregue["token"].as_str().unwrap();
    assert!(token.starts_with(PREFIXO_TOKEN));
    assert_eq!(a.consultar(&p).await["estado"], "entregue", "o token sai uma vez só");

    // O banco guarda só o hash.
    let t = token.to_string();
    let em_claro: i64 = a.state.db.with(move |c| c.query_row("SELECT COUNT(*) FROM conexao WHERE token_hash = ?1", [&t], |r| r.get(0))).await.unwrap();
    assert_eq!(em_claro, 0);

    let (st, eu) = a.chamar("GET", "/conexoes/atual", Some(token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(eu["usuario"], a.nome.as_str());
    let (_, lista) = a.chamar("GET", "/conexoes", Some(&a.sessao()), None).await;
    assert_eq!(lista["items"].as_array().unwrap().len(), 1);
    assert!(a.chamar("GET", "/conexoes/pendentes", Some(&a.sessao()), None).await.1["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn o_token_so_passa_pela_lista_fechada() {
    let a = montar().await;
    let token = a.conectar().await;
    let t = Some(token.as_str());

    // Cofre: consultar e lançar passam (o Cofre falso responde 200).
    assert_eq!(a.chamar("GET", "/vault/contas", t, None).await.0, StatusCode::OK);
    assert_eq!(a.chamar("POST", "/vault/transacoes", t, Some(serde_json::json!({}))).await.0, StatusCode::OK);
    assert_eq!(a.chamar("GET", "/tags", t, None).await.0, StatusCode::OK);

    for (metodo, caminho) in [
        ("DELETE", "/notas/ABC"),
        ("DELETE", "/tarefas/ABC"),
        ("GET", "/me/export"),
        ("POST", "/me/importacao/validar"),
        ("GET", "/me"),
        ("POST", "/me/senha"),
        ("GET", "/conexoes"),
        ("GET", "/conexoes/pendentes"),
        ("DELETE", "/vault/transacoes/T1"),
        ("PATCH", "/vault/transacoes/T1"),
        ("POST", "/vault/backup/exportar"),
        ("POST", "/vault/financeiro/exportar"),
        ("POST", "/vault/desbloquear"),
        ("POST", "/vault/bloquear"),
        ("DELETE", "/vault/anexos/A1"),
        ("POST", "/arquivos/excluir"),
        ("GET", "/lixeira"),
        ("POST", "/equipes"),
    ] {
        assert_eq!(a.chamar(metodo, caminho, t, Some(serde_json::json!({}))).await.0, StatusCode::FORBIDDEN, "{metodo} {caminho} não pode passar");
    }
    // Um token não aprova outro pedido.
    let p = a.pedir().await;
    let id = p["pedido_id"].as_str().unwrap();
    assert_eq!(a.chamar("POST", &format!("/conexoes/pedido/{id}/aprovar"), t, Some(serde_json::json!({ "codigo": p["codigo"] }))).await.0, StatusCode::FORBIDDEN);
    assert_eq!(a.chamar("DELETE", "/conexoes/X", t, None).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn revogada_ou_vencida_para_de_valer() {
    let a = montar().await;
    let token = a.conectar().await;
    assert_eq!(a.chamar("GET", "/conexoes/atual", Some(&token), None).await.0, StatusCode::OK);
    let id = a.chamar("GET", "/conexoes", Some(&a.sessao()), None).await.1["items"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(a.chamar("DELETE", &format!("/conexoes/{id}"), Some(&a.sessao()), None).await.0, StatusCode::OK);
    assert_eq!(a.chamar("GET", "/conexoes/atual", Some(&token), None).await.0, StatusCode::UNAUTHORIZED, "revogada vale nada");

    let outro = a.conectar().await;
    let uid = a.uid.clone();
    a.state.db.with(move |c| c.execute("UPDATE conexao SET expira_em = '2020-01-01T00:00:00+00:00' WHERE usuario_id = ?1 AND revogada_em IS NULL", [&uid])).await.unwrap();
    assert_eq!(a.chamar("GET", "/conexoes/atual", Some(&outro), None).await.0, StatusCode::UNAUTHORIZED, "vencida vale nada");
    assert!(a.chamar("GET", "/conexoes", Some(&a.sessao()), None).await.1["items"].as_array().unwrap().is_empty());
    assert_eq!(a.chamar("GET", "/conexoes/atual", Some("ecosc_inventado"), None).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn codigo_vencido_negado_ou_errado_demais_nao_aprova() {
    let a = montar().await;
    // Vencido.
    let p = a.pedir().await;
    travar().pedidos.get_mut(p["pedido_id"].as_str().unwrap()).unwrap().expira = Utc::now() - Duration::seconds(1);
    assert_eq!(a.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({})).await.0, StatusCode::CONFLICT);
    assert_eq!(a.consultar(&p).await["estado"], "vencido");

    // Negado pela pessoa.
    let p = a.pedir().await;
    let id = p["pedido_id"].as_str().unwrap();
    assert_eq!(a.chamar("POST", &format!("/conexoes/pedido/{id}/negar"), Some(&a.sessao()), None).await.0, StatusCode::OK);
    assert_eq!(a.consultar(&p).await["estado"], "negado");
    assert_eq!(a.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({})).await.0, StatusCode::CONFLICT);

    // Código errado 5 vezes: negado, e o certo não adianta mais.
    let p = a.pedir().await;
    for _ in 0..MAX_TENTATIVAS {
        assert_eq!(a.aprovar(&p, "ZZZ-ZZZZ", serde_json::json!({})).await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(a.consultar(&p).await["estado"], "negado");
    assert_eq!(a.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({})).await.0, StatusCode::CONFLICT);
}

#[tokio::test]
async fn limite_de_pedidos_pendentes_e_usuario_inexistente_nao_se_revela() {
    let a = montar().await;
    for _ in 0..MAX_PENDENTES_POR_USUARIO {
        a.pedir().await;
    }
    let (st, _) = a.chamar("POST", "/conexoes/pedido", None, Some(serde_json::json!({ "usuario": a.nome, "origem": "pc" }))).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);

    let fantasma = format!("ninguem{}", ecos_core::new_id().to_lowercase());
    let (st, p) = a.chamar("POST", "/conexoes/pedido", None, Some(serde_json::json!({ "usuario": fantasma, "origem": "pc" }))).await;
    assert_eq!(st, StatusCode::OK, "a resposta é igual à de um usuário que existe");
    assert!(p["codigo"].is_string() && p["segredo"].is_string());
    assert_eq!(a.consultar(&p).await["estado"], "pendente");
}

#[tokio::test]
async fn aprovar_pode_destrancar_o_cofre_e_senha_errada_nao_aprova() {
    let a = montar().await;
    let p = a.pedir().await;
    let codigo = p["codigo"].as_str().unwrap();
    let (st, v) = a.aprovar(&p, codigo, serde_json::json!({ "senha_cofre": "errada" })).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "{v}");
    assert!(v["message"].as_str().unwrap().contains("não foi aprovada"));
    assert_eq!(a.consultar(&p).await["estado"], "pendente", "senha errada do Cofre não aprova a conexão");

    let (st, v) = a.aprovar(&p, codigo, serde_json::json!({ "senha_cofre": "certa" })).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["cofre"], "destrancado");
    assert_eq!(a.consultar(&p).await["estado"], "aprovado");
}

#[tokio::test]
async fn senha_do_cofre_vale_para_o_espaco_escolhido_e_vai_para_o_mcp() {
    let a = montar().await;
    let equipe = format!("EQ{}", ecos_core::new_id());
    {
        let (e, u) = (equipe.clone(), a.uid.clone());
        a.state.db.with(move |c| {
            c.execute("INSERT INTO equipe (id, nome) VALUES (?1, 'CRBS')", [&e])?;
            c.execute("INSERT INTO membro_equipe (equipe_id, usuario_id, cargo) VALUES (?1, ?2, 'dono')", [&e, &u])
        }).await.unwrap();
    }
    let espaco = format!("equipe:{equipe}");

    // A senha do Cofre pessoal não abre o Cofre da equipe: o desbloqueio vai para o dono certo.
    let p = a.pedir().await;
    let codigo = p["codigo"].as_str().unwrap();
    let (st, v) = a.aprovar(&p, codigo, serde_json::json!({ "senha_cofre": "certa", "espaco_cofre": espaco })).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "{v}");
    assert_eq!(a.consultar(&p).await["estado"], "pendente");

    let (st, v) = a.aprovar(&p, codigo, serde_json::json!({ "senha_cofre": "da-equipe", "espaco_cofre": espaco })).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["cofre"], "destrancado");
    assert_eq!(v["espaco_cofre"], espaco.as_str());
    let entregue = a.consultar(&p).await;
    assert_eq!(entregue["espaco_cofre"], espaco.as_str(), "o MCP fica sabendo qual Cofre é o padrão");
    let token = entregue["token"].as_str().unwrap().to_string();

    // Com o token, o Cofre da equipe passa pelo proxy (a pessoa provou a senha) e a lista de equipes é visível.
    let req = Request::builder().method("GET").uri("/api/v1/vault/contas").header("authorization", format!("Bearer {token}")).header("x-ecos-espaco", &espaco).body(Body::empty()).unwrap();
    assert_eq!(a.app.clone().call(req).await.unwrap().status(), StatusCode::OK);
    assert_eq!(a.chamar("GET", "/equipes", Some(&token), None).await.0, StatusCode::OK);

    // Equipe de que a pessoa não é membro: 403, sem tentar a senha.
    let p = a.pedir().await;
    let (st, _) = a.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({ "senha_cofre": "da-equipe", "espaco_cofre": "equipe:OUTRA" })).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Sem senha, o espaço escolhido ainda vira o padrão da conexão.
    let p = a.pedir().await;
    let (st, _) = a.aprovar(&p, p["codigo"].as_str().unwrap(), serde_json::json!({ "espaco_cofre": espaco })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(a.consultar(&p).await["espaco_cofre"], espaco.as_str());
}

#[test]
fn lista_fechada_casa_o_caminho_inteiro() {
    let m = |s: &str| Method::from_bytes(s.as_bytes()).unwrap();
    assert!(permitido(&m("GET"), "/api/v1/notas/01ABC"));
    assert!(permitido(&m("PATCH"), "/tarefas/01ABC/status"));
    assert!(permitido(&m("GET"), "/vault/transacoes?inicio=2026-01-01"));
    assert!(!permitido(&m("GET"), "/notas/01ABC/versoes"), "prefixo não basta");
    assert!(!permitido(&m("GET"), "/notas/../me/export"));
    assert!(!permitido(&m("DELETE"), "/notas/01ABC"));
    assert!(!permitido(&m("PUT"), "/vault/preferencias/auto_bloqueio_horas"));
    assert!(!permitido(&m("GET"), "/vault/backup/historico"));
}

#[test]
fn codigo_sem_letras_ambiguas() {
    for _ in 0..500 {
        let c = gerar_codigo();
        assert_eq!(c.len(), 8);
        assert!(!c.contains(['0', 'O', '1', 'I', 'L']), "{c}");
    }
}
