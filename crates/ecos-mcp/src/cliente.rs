//! Fala com o Ecos e cuida da conexão: pede o código, espera a aprovação e guarda o token **só em memória**.
//! Nada é gravado em disco; quando o processo termina (a sessão do Claude fecha), o token some junto.

use chrono::{DateTime, Local, Utc};
use reqwest::Method;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;
use tokio::sync::Mutex;

/// Limite do servidor para anexos comuns (o Cofre aceita até 8 MB por comprovante e responde se passar).
const TAMANHO_MAXIMO_ARQUIVO: u64 = 120 * 1024 * 1024;

pub struct Config {
    pub url: String,
    pub usuario: String,
    pub origem: String,
    pub nome: String,
    pub proxy: Option<String>,
}

impl Config {
    pub fn do_ambiente() -> anyhow::Result<Self> {
        let var = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let url = var("ECOS_URL").unwrap_or_else(|| "http://ecos-vps:4090".to_string());
        let usuario = var("ECOS_USUARIO").ok_or_else(|| anyhow::anyhow!("defina ECOS_USUARIO com o seu nome de usuário do Ecos"))?;
        Ok(Self {
            url: url.trim_end_matches('/').to_string(),
            usuario,
            origem: var("ECOS_ORIGEM").unwrap_or_else(|| "pc".to_string()),
            nome: var("ECOS_NOME").unwrap_or_else(|| "Claude".to_string()),
            proxy: var("ECOS_PROXY"),
        })
    }
}

struct Pedido {
    id: String,
    segredo: String,
    codigo: String,
    expira: DateTime<Utc>,
}

#[derive(Default)]
struct Estado {
    token: Option<(String, DateTime<Utc>)>,
    pedido: Option<Pedido>,
    /// Espaço do Cofre escolhido na aprovação (`pessoal` ou `equipe:<id>`): é o padrão das ferramentas do Cofre.
    espaco: Option<String>,
}

/// Por que uma chamada não trouxe dado: falta aprovar a conexão (mensagem para mostrar à pessoa) ou deu erro.
pub enum Falha {
    Aprovar(String),
    Erro(String),
}

impl From<reqwest::Error> for Falha {
    fn from(e: reqwest::Error) -> Self {
        Falha::Erro(format!("Não consegui falar com o Ecos ({}). Confira se a rede (Tailscale) está ligada.", e.without_url()))
    }
}

pub struct Cliente {
    http: reqwest::Client,
    cfg: Config,
    estado: Mutex<Estado>,
}

fn hora(t: DateTime<Utc>) -> String {
    t.with_timezone(&Local).format("%H:%M:%S").to_string()
}

fn mime_por_extensao(caminho: &Path) -> &'static str {
    match caminho.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("heic") => "image/heic",
        Some("gif") => "image/gif",
        Some("txt") => "text/plain",
        Some("md") => "text/markdown",
        Some("csv") => "text/csv",
        Some("xml") => "application/xml",
        Some("json") => "application/json",
        Some("zip") => "application/zip",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// Mensagem de erro que o servidor mandou (`{ error, message }`), em português e sem detalhe técnico.
fn mensagem_de_erro(status: reqwest::StatusCode, corpo: &Value) -> String {
    let codigo = corpo["error"].as_str().unwrap_or_default();
    if codigo == "VAULT_LOCKED" {
        return "O Cofre deste espaço está trancado. Peça para a pessoa destrancar no app do Ecos (cada equipe tem a sua senha) ou, na próxima aprovação de conexão, escolher o espaço certo e marcar \"Destrancar o Cofre também\".".to_string();
    }
    let msg = corpo["message"].as_str().unwrap_or("Erro no Ecos.");
    let campos: Vec<String> = corpo["campos"].as_array().map(|a| a.iter().filter_map(|c| Some(format!("{}: {}", c["campo"].as_str()?, c["motivo"].as_str()?))).collect()).unwrap_or_default();
    if campos.is_empty() { format!("{msg} (HTTP {})", status.as_u16()) } else { format!("{msg} ({})", campos.join("; ")) }
}

impl Cliente {
    pub fn novo(cfg: Config) -> anyhow::Result<Self> {
        let mut b = reqwest::Client::builder().timeout(Duration::from_secs(60)).user_agent("ecos-mcp");
        if let Some(p) = &cfg.proxy {
            b = b.proxy(reqwest::Proxy::all(p)?);
        }
        Ok(Self { http: b.build()?, cfg, estado: Mutex::new(Estado::default()) })
    }

    fn url(&self, caminho: &str) -> String {
        format!("{}/api/v1{}", self.cfg.url, caminho)
    }

    fn texto_aprovar(&self, p: &Pedido) -> String {
        format!(
            "Preciso que você aprove a conexão com o Ecos. Código: {} (vale até {}, 2 minutos). \
             Abra a notificação do Ecos ou Configurações › Acesso do Claude e digite esse código. \
             [Para o Claude: mostre o código à pessoa exatamente como está, chame `aguardar_conexao` e depois repita o pedido.]",
            p.codigo,
            hora(p.expira)
        )
    }

    async fn novo_pedido(&self, estado: &mut Estado) -> Result<String, Falha> {
        let r = self.http.post(self.url("/conexoes/pedido")).json(&json!({ "usuario": self.cfg.usuario, "origem": self.cfg.origem, "nome": self.cfg.nome })).send().await?;
        let status = r.status();
        let v: Value = r.json().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Falha::Erro(mensagem_de_erro(status, &v)));
        }
        let expira = v["expira_em"].as_str().and_then(|s| DateTime::parse_from_rfc3339(s).ok()).map(|d| d.with_timezone(&Utc)).unwrap_or_else(|| Utc::now() + chrono::Duration::seconds(120));
        let p = Pedido {
            id: v["pedido_id"].as_str().unwrap_or_default().to_string(),
            segredo: v["segredo"].as_str().unwrap_or_default().to_string(),
            codigo: v["codigo"].as_str().unwrap_or_default().to_string(),
            expira,
        };
        let texto = self.texto_aprovar(&p);
        estado.pedido = Some(p);
        Ok(texto)
    }

    /// Consulta o pedido uma vez. `Ok(true)` = aprovado (token guardado), `Ok(false)` = ainda pendente.
    async fn consultar(&self, estado: &mut Estado) -> Result<bool, Falha> {
        let Some(p) = &estado.pedido else { return Ok(false) };
        let r = self.http.post(self.url(&format!("/conexoes/pedido/{}/token", p.id))).json(&json!({ "segredo": p.segredo })).send().await?;
        let v: Value = r.json().await.unwrap_or_default();
        match v["estado"].as_str().unwrap_or("vencido") {
            "aprovado" => {
                let expira = v["expira_em"].as_str().and_then(|s| DateTime::parse_from_rfc3339(s).ok()).map(|d| d.with_timezone(&Utc)).unwrap_or_else(Utc::now);
                estado.token = Some((v["token"].as_str().unwrap_or_default().to_string(), expira));
                estado.espaco = v["espaco_cofre"].as_str().map(str::to_string).filter(|e| !e.is_empty());
                estado.pedido = None;
                Ok(true)
            }
            "pendente" => Ok(false),
            "negado" => {
                estado.pedido = None;
                Err(Falha::Erro("A pessoa negou a conexão (ou errou o código várias vezes). Para tentar de novo, repita o pedido: um código novo será gerado.".to_string()))
            }
            _ => {
                estado.pedido = None;
                Ok(false)
            }
        }
    }

    /// Token válido, ou a mensagem pedindo aprovação (criando o pedido se preciso).
    async fn token(&self) -> Result<String, Falha> {
        let mut estado = self.estado.lock().await;
        if let Some((t, expira)) = &estado.token {
            if *expira > Utc::now() + chrono::Duration::seconds(30) {
                return Ok(t.clone());
            }
            estado.token = None;
        }
        if estado.pedido.as_ref().is_some_and(|p| p.expira > Utc::now()) {
            if self.consultar(&mut estado).await? {
                return Ok(estado.token.as_ref().map(|t| t.0.clone()).unwrap_or_default());
            }
            if let Some(p) = &estado.pedido {
                return Err(Falha::Aprovar(self.texto_aprovar(p)));
            }
        }
        Err(Falha::Aprovar(self.novo_pedido(&mut estado).await?))
    }

    /// Espera a aprovação do pedido atual (até o código vencer). Cria um pedido se não houver.
    pub async fn aguardar(&self) -> Result<String, Falha> {
        {
            let mut estado = self.estado.lock().await;
            if let Some((_, expira)) = &estado.token {
                if *expira > Utc::now() {
                    return Ok(format!("Já conectado ao Ecos até {}.", expira.with_timezone(&Local).format("%d/%m %H:%M")));
                }
            }
            if estado.pedido.as_ref().map_or(true, |p| p.expira <= Utc::now()) {
                return Err(Falha::Aprovar(self.novo_pedido(&mut estado).await?));
            }
        }
        loop {
            {
                let mut estado = self.estado.lock().await;
                if self.consultar(&mut estado).await? {
                    let expira = estado.token.as_ref().map(|t| t.1).unwrap_or_else(Utc::now);
                    return Ok(format!("Conexão aprovada. Vale até {}. Pode repetir o pedido agora.", expira.with_timezone(&Local).format("%d/%m %H:%M")));
                }
                if estado.pedido.as_ref().map_or(true, |p| p.expira <= Utc::now()) {
                    estado.pedido = None;
                    return Err(Falha::Erro("O código venceu sem aprovação (2 minutos). Repita o pedido para gerar um código novo.".to_string()));
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    /// Espaço do Cofre que vale para esta chamada: o pedido (`pessoal`, `equipe:<id>` ou só o id da equipe) ou o da aprovação.
    async fn espaco_efetivo(&self, pedido: Option<&str>) -> Option<String> {
        match pedido.map(str::trim).filter(|e| !e.is_empty()) {
            Some("pessoal") => Some("pessoal".to_string()),
            Some(e) if e.starts_with("equipe:") => Some(e.to_string()),
            Some(e) => Some(format!("equipe:{e}")),
            None => self.estado.lock().await.espaco.clone(),
        }
    }

    /// Espaço do Cofre escolhido na aprovação, se já houver conexão.
    pub async fn espaco_padrao(&self) -> Option<String> {
        self.estado.lock().await.espaco.clone()
    }

    async fn enviar(&self, espaco: Option<&str>, metodo: Method, caminho: &str, montar: impl Fn(reqwest::RequestBuilder) -> reqwest::RequestBuilder) -> Result<Value, Falha> {
        for tentativa in 0..2 {
            let token = self.token().await?;
            let mut req = self.http.request(metodo.clone(), self.url(caminho)).bearer_auth(&token);
            if caminho.starts_with("/vault/") {
                if let Some(e) = self.espaco_efetivo(espaco).await {
                    req = req.header("x-ecos-espaco", e);
                }
            }
            let r = montar(req).send().await?;
            let status = r.status();
            let v: Value = r.json().await.unwrap_or(Value::Null);
            if status == reqwest::StatusCode::UNAUTHORIZED && v["error"] != "VAULT_LOCKED" && v["error"] != "INVALID_CREDENTIALS" && tentativa == 0 {
                // Token vencido ou revogado: esquece e começa uma aprovação nova.
                self.estado.lock().await.token = None;
                continue;
            }
            if !status.is_success() {
                return Err(Falha::Erro(mensagem_de_erro(status, &v)));
            }
            return Ok(v);
        }
        Err(Falha::Erro("O Ecos recusou a conexão.".to_string()))
    }

    pub async fn get(&self, caminho: &str, consulta: &[(&str, String)]) -> Result<Value, Falha> {
        self.get_em(None, caminho, consulta).await
    }

    /// Como `get`, mas no Cofre do espaço pedido (só vale para caminhos `/vault/…`).
    pub async fn get_em(&self, espaco: Option<&str>, caminho: &str, consulta: &[(&str, String)]) -> Result<Value, Falha> {
        let consulta: Vec<(String, String)> = consulta.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.to_string(), v.clone())).collect();
        self.enviar(espaco, Method::GET, caminho, |r| r.query(&consulta)).await
    }

    pub async fn json(&self, metodo: Method, caminho: &str, corpo: Value) -> Result<Value, Falha> {
        self.json_em(None, metodo, caminho, corpo).await
    }

    pub async fn json_em(&self, espaco: Option<&str>, metodo: Method, caminho: &str, corpo: Value) -> Result<Value, Falha> {
        self.enviar(espaco, metodo, caminho, |r| r.json(&corpo)).await
    }

    /// Envia um arquivo do disco desta sessão (campo multipart `arquivo`).
    pub async fn arquivo(&self, caminho_api: &str, arquivo: &str) -> Result<Value, Falha> {
        self.arquivo_em(None, caminho_api, arquivo).await
    }

    pub async fn arquivo_em(&self, espaco: Option<&str>, caminho_api: &str, arquivo: &str) -> Result<Value, Falha> {
        let p = Path::new(arquivo);
        let meta = std::fs::metadata(p).map_err(|_| Falha::Erro(format!("Não achei o arquivo {arquivo} nesta sessão.")))?;
        if !meta.is_file() {
            return Err(Falha::Erro(format!("{arquivo} não é um arquivo.")));
        }
        if meta.len() > TAMANHO_MAXIMO_ARQUIVO {
            return Err(Falha::Erro("O arquivo passa de 120 MB, o limite do Ecos.".to_string()));
        }
        let bytes = std::fs::read(p).map_err(|e| Falha::Erro(format!("Não consegui ler {arquivo}: {e}")))?;
        let nome = p.file_name().and_then(|n| n.to_str()).unwrap_or("arquivo").to_string();
        let mime = mime_por_extensao(p);
        self.enviar(espaco, Method::POST, caminho_api, move |r| {
            let parte = reqwest::multipart::Part::bytes(bytes.clone()).file_name(nome.clone()).mime_str(mime).expect("mime fixo e válido");
            r.multipart(reqwest::multipart::Form::new().part("arquivo", parte))
        })
        .await
    }

    pub fn base(&self) -> &str {
        &self.cfg.url
    }
}
