//! Conexões aprovadas por aparelho: é como o MCP do Claude ganha acesso ao Ecos sem guardar senha nem token longo.
//!
//! 1. O MCP pede (`POST /conexoes/pedido`, público): recebe um código de 2 minutos e um segredo do pedido.
//! 2. A pessoa, num aparelho já logado, vê o pedido (notificação + `GET /conexoes/pendentes`), digita o código que o Claude mostrou no chat e
//!    aprova (`POST /conexoes/pedido/:id/aprovar`), escolhendo a validade (1h, 8h ou 24h) e, se quiser, destrancando
//!    o Cofre com a senha digitada ali.
//! 3. O MCP consulta (`POST /conexoes/pedido/:id/token`, com o segredo) e recebe o token **uma única vez**.
//!
//! O token (`ecosc_…`) só passa pelas rotas de `permitido`: criar, ler, buscar e editar notas e tarefas, anexar
//! arquivos, e no Cofre criar e buscar transações e enviar comprovantes. Nada de excluir, exportar, importar, conta
//! ou equipes. O banco guarda só o hash do token; o pedido (código e segredo) vive só em memória.

use axum::extract::{ConnectInfo, Path, State};
use axum::http::Method;
use axum::{Extension, Json};
use chrono::{DateTime, Duration, Utc};
use ecos_core::ErrorCode;
use rand::Rng;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::{Mutex, OnceLock};
use subtle::ConstantTimeEq;

use crate::auth::session;
use crate::error::{AppError, AppResult};
use crate::middleware::auth_guard::UsuarioAutenticado;
use crate::state::AppState;

/// Prefixo dos tokens de conexão: é por ele que o guard sabe que não é um JWT de sessão.
pub const PREFIXO_TOKEN: &str = "ecosc_";
/// O código vale 2 minutos.
pub const VALIDADE_CODIGO_SEGUNDOS: i64 = 120;
/// Validades que a pessoa pode escolher na aprovação (horas). O máximo é 24h: não existe "para sempre".
pub const VALIDADES_HORAS: [i64; 3] = [1, 8, 24];
/// Sem letras ambíguas (0/O, 1/I/L): 31 símbolos, 7 posições (~34 bits) para uma janela de 2 minutos.
const ALFABETO: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const TAMANHO_CODIGO: usize = 7;
const MAX_PENDENTES_POR_USUARIO: usize = 3;
const MAX_PEDIDOS_POR_HORA: usize = 10;
/// Errou o código tantas vezes: o pedido é negado e o MCP precisa pedir outro.
const MAX_TENTATIVAS: u32 = 5;
/// O pedido some da memória este tempo depois de vencer (dá tempo de o MCP ler "vencido"/"negado").
const RETENCAO_SEGUNDOS: i64 = 600;

/// Conexão que autenticou a requisição (só existe quando quem chama é o MCP, não uma sessão).
#[derive(Debug, Clone)]
pub struct ConexaoAtual(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Estado {
    Pendente,
    Aprovado,
    Negado,
}

struct Pedido {
    /// `None` para um pedido feito a um usuário que não existe: parece normal, mas nunca é aprovado (não revela
    /// quais nomes de usuário existem).
    usuario_id: Option<String>,
    segredo_hash: String,
    codigo: String,
    origem: String,
    nome: String,
    ip: Option<String>,
    criado: DateTime<Utc>,
    expira: DateTime<Utc>,
    estado: Estado,
    tentativas: u32,
    /// Token pronto para entregar (sai da memória na primeira leitura).
    entrega: Option<(String, DateTime<Utc>, i64)>,
    /// Espaço do Cofre que a conexão usa por padrão (`pessoal` ou `equipe:<id>`), escolhido na aprovação.
    espaco_cofre: Option<String>,
}

#[derive(Default)]
struct Registro {
    pedidos: HashMap<String, Pedido>,
    /// Quando cada nome de usuário pediu conexão (para o limite por hora).
    historico: HashMap<String, VecDeque<DateTime<Utc>>>,
}

fn registro() -> &'static Mutex<Registro> {
    static R: OnceLock<Mutex<Registro>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(Registro::default()))
}

fn travar() -> std::sync::MutexGuard<'static, Registro> {
    registro().lock().unwrap_or_else(|e| e.into_inner())
}

fn limpar(r: &mut Registro, agora: DateTime<Utc>) {
    r.pedidos.retain(|_, p| p.expira + Duration::seconds(RETENCAO_SEGUNDOS) > agora);
    for fila in r.historico.values_mut() {
        while fila.front().is_some_and(|t| *t + Duration::hours(1) < agora) {
            fila.pop_front();
        }
    }
    r.historico.retain(|_, f| !f.is_empty());
}

fn gerar_codigo() -> String {
    let mut rng = rand::thread_rng();
    let bruto: String = (0..TAMANHO_CODIGO).map(|_| ALFABETO[rng.gen_range(0..ALFABETO.len())] as char).collect();
    format!("{}-{}", &bruto[..3], &bruto[3..])
}

/// Maiúsculas, sem traço nem espaço: "k7f 2qm" vale o mesmo que "K7F-2QM".
fn normalizar_codigo(codigo: &str) -> String {
    codigo.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect()
}

fn iguais(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

fn gerar_token() -> String {
    format!("{PREFIXO_TOKEN}{}", session::gerar_refresh_token())
}

fn origem_valida(origem: &str) -> &'static str {
    match origem {
        "pc" => "pc",
        "nuvem" => "nuvem",
        _ => "outro",
    }
}

fn texto_da_origem(origem: &str) -> &'static str {
    match origem {
        "pc" => "no computador",
        "nuvem" => "na nuvem",
        _ => "em outro lugar",
    }
}

// ---------------------------------------------------------------------------------------------------------------
// O que o token pode fazer.
// ---------------------------------------------------------------------------------------------------------------

/// Rotas liberadas para um token de conexão (caminho sem `/api/v1`, `:id` casa um segmento qualquer).
/// Tudo que não está aqui responde 403, mesmo que a pessoa tenha acesso pela tela.
const PERMITIDAS: &[(&str, &str)] = &[
    // Notas e tarefas: ler, buscar, criar, editar, anexar.
    ("GET", "/busca"),
    ("GET", "/notas"),
    ("GET", "/notas/:id"),
    ("GET", "/tarefas"),
    ("GET", "/tarefas/:id"),
    ("GET", "/pastas"),
    ("GET", "/tags"),
    ("GET", "/captura/campos-compativeis"),
    ("POST", "/captura"),
    ("POST", "/notas"),
    ("POST", "/tarefas"),
    ("PATCH", "/notas/:id"),
    ("PATCH", "/tarefas/:id"),
    ("PATCH", "/tarefas/:id/status"),
    ("POST", "/notas/:id/anexos"),
    ("POST", "/tarefas/:id/anexos"),
    ("POST", "/inbox"),
    // A própria conexão (o MCP pergunta até quando vale).
    ("GET", "/conexoes/atual"),
    // As equipes da pessoa (cada uma tem o seu Cofre), para escolher o espaço das ferramentas do Cofre.
    ("GET", "/equipes"),
    // Cofre: consultar, lançar, comprovantes. Nada de excluir, exportar, backup, fechamento, importar ou config.
    ("GET", "/vault/config"),
    ("GET", "/vault/preferencias"),
    ("GET", "/vault/contas"),
    ("GET", "/vault/categorias"),
    ("GET", "/vault/formas-pagamento"),
    ("GET", "/vault/beneficiarios"),
    ("GET", "/vault/busca"),
    ("GET", "/vault/transacoes"),
    ("GET", "/vault/transacoes/:id"),
    ("POST", "/vault/transacoes"),
    ("POST", "/vault/transacoes/:id/anexos"),
    ("POST", "/vault/comprovantes"),
    ("GET", "/vault/comprovantes/rascunhos"),
    ("GET", "/vault/comprovantes/rascunhos/:id"),
    ("POST", "/vault/comprovantes/rascunhos/:id/confirmar"),
];

pub fn permitido(metodo: &Method, caminho: &str) -> bool {
    let caminho = caminho.strip_prefix("/api/v1").unwrap_or(caminho);
    let caminho = caminho.split('?').next().unwrap_or(caminho);
    let partes: Vec<&str> = caminho.trim_end_matches('/').split('/').collect();
    PERMITIDAS.iter().any(|(m, padrao)| {
        if *m != metodo.as_str() {
            return false;
        }
        let modelo: Vec<&str> = padrao.split('/').collect();
        modelo.len() == partes.len()
            && modelo.iter().zip(&partes).all(|(a, b)| if *a == ":id" { !b.is_empty() && *b != ".." } else { a == b })
    })
}

/// Autentica um token `ecosc_…`: devolve `(usuario_id, conexao_id)` se a conexão existe, não foi revogada e não
/// venceu. Anota o último uso (no máximo uma escrita por minuto por conexão).
pub async fn autenticar(state: &AppState, token: &str) -> Result<(String, String), AppError> {
    let hash = session::hash_refresh_token(token);
    let linha: Option<(String, String, String, Option<String>)> = state
        .db
        .with_read(move |c| {
            c.query_row("SELECT id, usuario_id, expira_em, revogada_em FROM conexao WHERE token_hash = ?1", [&hash], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()
        })
        .await
        .map_err(|_| AppError::new(ErrorCode::InternalError))?;
    let Some((id, usuario_id, expira_em, revogada_em)) = linha else { return Err(AppError::new(ErrorCode::Unauthorized)) };
    let vencida = DateTime::parse_from_rfc3339(&expira_em).map(|e| e.with_timezone(&Utc) <= Utc::now()).unwrap_or(true);
    if revogada_em.is_some() || vencida {
        return Err(AppError::new(ErrorCode::Unauthorized).with_message("Esta conexão venceu ou foi revogada. Peça um código novo."));
    }
    anotar_uso(state, &id);
    Ok((usuario_id, id))
}

fn anotar_uso(state: &AppState, conexao_id: &str) {
    static ULTIMO: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
    {
        let mut mapa = ULTIMO.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
        if mapa.get(conexao_id).is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(60)) {
            return;
        }
        mapa.insert(conexao_id.to_string(), std::time::Instant::now());
    }
    let (db, id) = (state.db.clone(), conexao_id.to_string());
    tokio::spawn(async move {
        let agora = Utc::now().to_rfc3339();
        let _ = db.with(move |c| c.execute("UPDATE conexao SET ultimo_uso_em = ?1 WHERE id = ?2", [&agora, &id])).await;
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Rotas públicas (o MCP ainda não tem token).
// ---------------------------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct PedidoPayload {
    pub usuario: String,
    #[serde(default)]
    pub origem: String,
    #[serde(default)]
    pub nome: String,
}

/// `POST /conexoes/pedido` — cria o pedido e avisa os aparelhos da pessoa.
pub async fn pedir(State(state): State<AppState>, conexao: Option<ConnectInfo<SocketAddr>>, Json(payload): Json<PedidoPayload>) -> AppResult<Json<serde_json::Value>> {
    let nome_usuario = payload.usuario.trim().to_lowercase();
    if nome_usuario.is_empty() || nome_usuario.len() > 64 {
        return Err(AppError::new(ErrorCode::ValidationError).with_message("Informe o nome de usuário do Ecos."));
    }
    let origem = origem_valida(payload.origem.trim()).to_string();
    let nome: String = payload.nome.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    let nome = if nome.is_empty() { "Claude".to_string() } else { nome };
    let ip = conexao.map(|c| c.0.ip().to_string());

    let usuario_id: Option<String> = {
        let n = nome_usuario.clone();
        state.db.with_read(move |c| c.query_row("SELECT id FROM usuario WHERE nome_usuario = ?1 COLLATE NOCASE", [&n], |r| r.get(0)).optional()).await?
    };

    let agora = Utc::now();
    let (id, segredo, codigo, expira) = {
        let mut r = travar();
        limpar(&mut r, agora);
        let fila = r.historico.entry(nome_usuario.clone()).or_default();
        if fila.len() >= MAX_PEDIDOS_POR_HORA {
            return Err(AppError::new(ErrorCode::RateLimited).with_message("Muitos pedidos de conexão na última hora. Tente mais tarde."));
        }
        fila.push_back(agora);
        let pendentes = r.pedidos.values().filter(|p| p.estado == Estado::Pendente && p.expira > agora && p.usuario_id.is_some() && p.usuario_id == usuario_id).count();
        if pendentes >= MAX_PENDENTES_POR_USUARIO {
            return Err(AppError::new(ErrorCode::RateLimited).with_message("Já existem pedidos de conexão esperando aprovação. Aprove, negue ou espere vencerem."));
        }
        let (id, segredo, codigo) = (ecos_core::new_id(), session::gerar_refresh_token(), gerar_codigo());
        let expira = agora + Duration::seconds(VALIDADE_CODIGO_SEGUNDOS);
        r.pedidos.insert(
            id.clone(),
            Pedido {
                usuario_id: usuario_id.clone(),
                segredo_hash: session::hash_refresh_token(&segredo),
                codigo: codigo.clone(),
                origem: origem.clone(),
                nome: nome.clone(),
                ip,
                criado: agora,
                expira,
                estado: Estado::Pendente,
                tentativas: 0,
                entrega: None,
                espaco_cofre: None,
            },
        );
        (id, segredo, codigo, expira)
    };

    if let Some(uid) = usuario_id {
        let corpo = format!("{nome} {} pediu acesso ao seu Ecos. Digite o código que o Claude mostrou para aprovar (vale 2 minutos).", texto_da_origem(&origem));
        let chave = format!("conexao:{id}");
        let res = state.db.with(move |c| crate::routes::notificacoes::criar_com_acao(c, &uid, "conexoes", "Pedido de conexão do Claude", &corpo, Some(&chave), Some("/configuracoes/claude"))).await;
        if let Err(e) = res {
            tracing::error!(error = %e, "conexões: não foi possível avisar sobre o pedido");
        }
    }

    Ok(Json(serde_json::json!({
        "pedido_id": id,
        "segredo": segredo,
        "codigo": codigo,
        "expira_em": expira.to_rfc3339(),
        "intervalo_segundos": 2,
    })))
}

#[derive(Debug, Deserialize)]
pub struct ConsultaPayload {
    pub segredo: String,
}

/// `POST /conexoes/pedido/:id/token` — o MCP consulta o pedido. Devolve o token uma única vez.
pub async fn consultar(Path(id): Path<String>, Json(payload): Json<ConsultaPayload>) -> AppResult<Json<serde_json::Value>> {
    let agora = Utc::now();
    let mut r = travar();
    limpar(&mut r, agora);
    let Some(pedido) = r.pedidos.get_mut(&id) else {
        return Ok(Json(serde_json::json!({ "estado": "vencido" })));
    };
    if !iguais(&pedido.segredo_hash, &session::hash_refresh_token(&payload.segredo)) {
        return Ok(Json(serde_json::json!({ "estado": "vencido" })));
    }
    let resposta = match pedido.estado {
        Estado::Negado => serde_json::json!({ "estado": "negado" }),
        Estado::Pendente if pedido.expira <= agora => serde_json::json!({ "estado": "vencido" }),
        Estado::Pendente => serde_json::json!({ "estado": "pendente", "expira_em": pedido.expira.to_rfc3339() }),
        Estado::Aprovado => match pedido.entrega.take() {
            Some((token, expira, horas)) => serde_json::json!({ "estado": "aprovado", "token": token, "expira_em": expira.to_rfc3339(), "validade_horas": horas, "espaco_cofre": pedido.espaco_cofre }),
            None => serde_json::json!({ "estado": "entregue" }),
        },
    };
    Ok(Json(resposta))
}

// ---------------------------------------------------------------------------------------------------------------
// Rotas de quem está logado (só sessão: um token de conexão não chega aqui, ver `permitido`).
// ---------------------------------------------------------------------------------------------------------------

fn exigir_sessao_comum(conexao: &Option<Extension<ConexaoAtual>>) -> AppResult<()> {
    if conexao.is_some() {
        return Err(AppError::new(ErrorCode::Forbidden).with_message("Uma conexão não pode aprovar, negar nem revogar conexões."));
    }
    Ok(())
}

/// `GET /conexoes/pendentes` — pedidos esperando aprovação desta pessoa.
pub async fn pendentes(Extension(usuario): Extension<UsuarioAutenticado>, conexao: Option<Extension<ConexaoAtual>>) -> AppResult<Json<serde_json::Value>> {
    exigir_sessao_comum(&conexao)?;
    let agora = Utc::now();
    let mut r = travar();
    limpar(&mut r, agora);
    let mut itens: Vec<(DateTime<Utc>, serde_json::Value)> = r
        .pedidos
        .iter()
        .filter(|(_, p)| p.estado == Estado::Pendente && p.expira > agora && p.usuario_id.as_deref() == Some(usuario.0.as_str()))
        .map(|(id, p)| {
            (
                p.criado,
                // Sem o código: a pessoa digita o que o Claude mostrou no chat. É isso que prova que o pedido é o dela.
                serde_json::json!({
                    "id": id,
                    "origem": p.origem,
                    "nome": p.nome,
                    "ip": p.ip,
                    "criado_em": p.criado.to_rfc3339(),
                    "expira_em": p.expira.to_rfc3339(),
                }),
            )
        })
        .collect();
    itens.sort_by_key(|(t, _)| *t);
    Ok(Json(serde_json::json!({ "items": itens.into_iter().map(|(_, v)| v).collect::<Vec<_>>(), "validades_horas": VALIDADES_HORAS })))
}

#[derive(Debug, Deserialize)]
pub struct AprovarPayload {
    pub codigo: String,
    #[serde(default = "validade_padrao")]
    pub validade_horas: i64,
    /// Senha do Cofre, digitada no aparelho que aprova: destranca o Cofre junto. Nunca vai para o MCP.
    #[serde(default)]
    pub senha_cofre: Option<String>,
    /// Espaço do Cofre desta conexão: `pessoal` (padrão) ou `equipe:<id>`. A senha vale para o Cofre desse espaço
    /// (cada equipe tem a sua) e as ferramentas do Cofre usam esse espaço quando não pedem outro.
    #[serde(default)]
    pub espaco_cofre: Option<String>,
}

fn validade_padrao() -> i64 {
    24
}

/// `POST /conexoes/pedido/:id/aprovar`.
pub async fn aprovar(
    State(state): State<AppState>,
    Extension(usuario): Extension<UsuarioAutenticado>,
    conexao: Option<Extension<ConexaoAtual>>,
    Path(id): Path<String>,
    Json(payload): Json<AprovarPayload>,
) -> AppResult<Json<serde_json::Value>> {
    exigir_sessao_comum(&conexao)?;
    if !VALIDADES_HORAS.contains(&payload.validade_horas) {
        return Err(AppError::new(ErrorCode::ValidationError).with_message("A conexão vale 1, 8 ou 24 horas."));
    }
    // Confere o pedido e o código antes de qualquer outra coisa (o Cofre só é destrancado se o código bater).
    let (origem, nome) = {
        let agora = Utc::now();
        let mut r = travar();
        limpar(&mut r, agora);
        let pedido = r.pedidos.get_mut(&id).filter(|p| p.usuario_id.as_deref() == Some(usuario.0.as_str()));
        let Some(pedido) = pedido else {
            return Err(AppError::new(ErrorCode::NotFound).with_message("Este pedido de conexão não existe mais."));
        };
        if pedido.estado != Estado::Pendente || pedido.expira <= agora {
            return Err(AppError::new(ErrorCode::Conflict).with_message("Este pedido já venceu ou já foi respondido. Peça um código novo ao Claude."));
        }
        if !iguais(&normalizar_codigo(&pedido.codigo), &normalizar_codigo(&payload.codigo)) {
            pedido.tentativas += 1;
            if pedido.tentativas >= MAX_TENTATIVAS {
                pedido.estado = Estado::Negado;
                return Err(AppError::new(ErrorCode::InvalidCredentials).with_message("Código errado muitas vezes. O pedido foi negado."));
            }
            return Err(AppError::new(ErrorCode::InvalidCredentials).with_message("O código não confere com o que o Claude mostrou."));
        }
        (pedido.origem.clone(), pedido.nome.clone())
    };

    // Qual Cofre: o pessoal ou o de uma equipe (só de quem é membro). O dono é um id opaco para o Cofre.
    let espaco = payload.espaco_cofre.as_deref().map(str::trim).filter(|e| !e.is_empty()).unwrap_or("pessoal").to_string();
    let dono = crate::routes::vault_proxy::dono_do_cofre(&state, &usuario.0, Some(&espaco)).await?;

    let mut cofre = serde_json::Value::Null;
    if let Some(senha) = payload.senha_cofre.filter(|s| !s.is_empty()) {
        if !state.config.vault_enabled {
            return Err(AppError::new(ErrorCode::VaultDisabled));
        }
        let resposta = crate::routes::vault_proxy::requisicao_interna(&state, reqwest::Method::POST, "/vault/desbloquear", &dono)
            .await
            .header(crate::routes::vault_proxy::CABECALHO_AUTOR, usuario.0.as_str())
            .json(&serde_json::json!({ "senha": senha }))
            .send()
            .await
            .map_err(|_| AppError::new(ErrorCode::InternalError).with_message("Cofre indisponível no momento."))?;
        if !resposta.status().is_success() {
            let status = resposta.status();
            let corpo: serde_json::Value = resposta.json().await.unwrap_or_default();
            let msg = corpo["message"].as_str().unwrap_or("Não foi possível destrancar o Cofre.").to_string();
            let codigo = if status == reqwest::StatusCode::UNAUTHORIZED { ErrorCode::InvalidCredentials } else { ErrorCode::ValidationError };
            return Err(AppError::new(codigo).with_message(format!("{msg} A conexão não foi aprovada.")));
        }
        // No Cofre de uma equipe, quem provou a senha é a pessoa: sem isso o proxy trataria o Cofre como trancado.
        crate::routes::vault_proxy::marcar_verificado(&usuario.0, &dono);
        cofre = serde_json::json!("destrancado");
    }

    let token = gerar_token();
    let (conexao_id, agora) = (ecos_core::new_id(), Utc::now());
    let expira = agora + Duration::hours(payload.validade_horas);
    {
        let (cid, uid, hash, o, n, criada, exp) = (conexao_id.clone(), usuario.0.clone(), session::hash_refresh_token(&token), origem.clone(), nome.clone(), agora.to_rfc3339(), expira.to_rfc3339());
        state
            .db
            .with(move |c| {
                c.execute(
                    "INSERT INTO conexao (id, usuario_id, token_hash, origem, nome, criada_em, expira_em) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![cid, uid, hash, o, n, criada, exp],
                )
            })
            .await?;
    }
    let entregue = {
        let mut r = travar();
        match r.pedidos.get_mut(&id) {
            Some(p) if p.estado == Estado::Pendente => {
                p.estado = Estado::Aprovado;
                p.entrega = Some((token, expira, payload.validade_horas));
                p.espaco_cofre = Some(espaco.clone());
                true
            }
            _ => false,
        }
    };
    if !entregue {
        // Corrida rara: o pedido venceu enquanto o Cofre destrancava. A conexão não chega a ninguém; revoga.
        let cid = conexao_id.clone();
        let agora = Utc::now().to_rfc3339();
        let _ = state.db.with(move |c| c.execute("UPDATE conexao SET revogada_em = ?1 WHERE id = ?2", [&agora, &cid])).await;
        return Err(AppError::new(ErrorCode::Conflict).with_message("O pedido venceu antes da aprovação. Peça um código novo ao Claude."));
    }
    let chave = format!("conexao:{id}");
    let uid = usuario.0.clone();
    let _ = state.db.with(move |c| c.execute("UPDATE notificacao SET lida = 1 WHERE usuario_id = ?1 AND chave = ?2", [&uid, &chave])).await;

    Ok(Json(serde_json::json!({ "ok": true, "conexao_id": conexao_id, "expira_em": expira.to_rfc3339(), "cofre": cofre, "espaco_cofre": espaco })))
}

/// `POST /conexoes/pedido/:id/negar`.
pub async fn negar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, conexao: Option<Extension<ConexaoAtual>>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    exigir_sessao_comum(&conexao)?;
    {
        let mut r = travar();
        match r.pedidos.get_mut(&id).filter(|p| p.usuario_id.as_deref() == Some(usuario.0.as_str())) {
            Some(p) if p.estado == Estado::Pendente => p.estado = Estado::Negado,
            Some(_) => {}
            None => return Err(AppError::new(ErrorCode::NotFound).with_message("Este pedido de conexão não existe mais.")),
        }
    }
    let chave = format!("conexao:{id}");
    let uid = usuario.0.clone();
    let _ = state.db.with(move |c| c.execute("UPDATE notificacao SET lida = 1 WHERE usuario_id = ?1 AND chave = ?2", [&uid, &chave])).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// `GET /conexoes` — conexões que ainda valem.
pub async fn listar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, conexao: Option<Extension<ConexaoAtual>>) -> AppResult<Json<serde_json::Value>> {
    exigir_sessao_comum(&conexao)?;
    let uid = usuario.0.clone();
    let linhas: Vec<(String, String, String, String, String, Option<String>)> = state
        .db
        .with_read(move |c| {
            let mut stmt = c.prepare("SELECT id, origem, nome, criada_em, expira_em, ultimo_uso_em FROM conexao WHERE usuario_id = ?1 AND revogada_em IS NULL ORDER BY criada_em DESC")?;
            let linhas = stmt.query_map([&uid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(linhas)
        })
        .await?;
    let agora = Utc::now();
    let itens: Vec<serde_json::Value> = linhas
        .into_iter()
        .filter(|l| DateTime::parse_from_rfc3339(&l.4).is_ok_and(|e| e.with_timezone(&Utc) > agora))
        .map(|(id, origem, nome, criada_em, expira_em, ultimo_uso_em)| serde_json::json!({ "id": id, "origem": origem, "nome": nome, "criada_em": criada_em, "expira_em": expira_em, "ultimo_uso_em": ultimo_uso_em }))
        .collect();
    Ok(Json(serde_json::json!({ "items": itens })))
}

/// `DELETE /conexoes/:id` — revoga na hora.
pub async fn revogar(State(state): State<AppState>, Extension(usuario): Extension<UsuarioAutenticado>, conexao: Option<Extension<ConexaoAtual>>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    exigir_sessao_comum(&conexao)?;
    let agora = Utc::now().to_rfc3339();
    let uid = usuario.0.clone();
    let n = state
        .db
        .with(move |c| c.execute("UPDATE conexao SET revogada_em = ?1 WHERE id = ?2 AND usuario_id = ?3 AND revogada_em IS NULL", [&agora, &id, &uid]))
        .await?;
    if n == 0 {
        return Err(AppError::new(ErrorCode::NotFound).with_message("Conexão não encontrada."));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// `GET /conexoes/atual` — para o MCP: até quando a conexão vale e o que ela pode fazer.
pub async fn atual(State(state): State<AppState>, conexao: Option<Extension<ConexaoAtual>>) -> AppResult<Json<serde_json::Value>> {
    let Some(Extension(ConexaoAtual(id))) = conexao else {
        return Err(AppError::new(ErrorCode::NotFound).with_message("Esta requisição não veio de uma conexão."));
    };
    let linha: Option<(String, String, String, String)> = state
        .db
        .with_read(move |c| {
            c.query_row("SELECT c.nome, c.origem, c.expira_em, u.nome_usuario FROM conexao c JOIN usuario u ON u.id = c.usuario_id WHERE c.id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()
        })
        .await?;
    let Some((nome, origem, expira_em, usuario)) = linha else { return Err(AppError::new(ErrorCode::Unauthorized)) };
    Ok(Json(serde_json::json!({
        "usuario": usuario,
        "nome": nome,
        "origem": origem,
        "expira_em": expira_em,
        "pode": PERMITIDAS.iter().map(|(m, c)| format!("{m} {c}")).collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod testes;
