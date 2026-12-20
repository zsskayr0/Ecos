//! Ferramentas que o Claude vê. Cada uma chama a API do Ecos com o token da conexão; sem token, a resposta é o
//! pedido de aprovação (com o código), que o Claude repassa à pessoa.

use reqwest::Method;
use rmcp::handler::server::{router::tool::ToolRouter, wrapper::Parameters};
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{schemars, tool, tool_handler, tool_router, ServerHandler};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;

use crate::cliente::{Cliente, Falha};

type Saida = Result<String, String>;

fn saida(r: Result<Value, Falha>, resumo: impl FnOnce(&Value) -> String) -> Saida {
    match r {
        Ok(v) => Ok(resumo(&v)),
        Err(Falha::Aprovar(m)) => Ok(m),
        Err(Falha::Erro(m)) => Err(m),
    }
}

fn bonito(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// Insere `chave` em `m` só quando veio um valor.
fn por<T: serde::Serialize>(m: &mut Map<String, Value>, chave: &str, valor: &Option<T>) {
    if let Some(v) = valor {
        m.insert(chave.to_string(), json!(v));
    }
}

/// "45", "45,5", "R$ 1.234,56", "45.90" → centavos.
pub fn centavos(texto: &str) -> Result<i64, String> {
    let limpo: String = texto.chars().filter(|c| c.is_ascii_digit() || *c == ',' || *c == '.' || *c == '-').collect();
    let negativo = limpo.starts_with('-');
    let limpo = limpo.trim_start_matches('-');
    let normal = if let Some(i) = limpo.rfind(',') {
        format!("{}.{}", limpo[..i].replace('.', ""), &limpo[i + 1..])
    } else if limpo.matches('.').count() == 1 && limpo.rsplit('.').next().is_some_and(|d| d.len() <= 2) {
        limpo.to_string()
    } else {
        limpo.replace('.', "")
    };
    let (inteiro, frac) = normal.split_once('.').unwrap_or((&normal, ""));
    if inteiro.is_empty() && frac.is_empty() || frac.len() > 2 {
        return Err(format!("Valor inválido: {texto}. Use algo como 45,90."));
    }
    let i: i64 = if inteiro.is_empty() { 0 } else { inteiro.parse().map_err(|_| format!("Valor inválido: {texto}."))? };
    let f: i64 = format!("{frac:0<2}").parse().map_err(|_| format!("Valor inválido: {texto}."))?;
    let total = i * 100 + f;
    Ok(if negativo { -total } else { total })
}

fn reais(centavos: i64) -> String {
    format!("R$ {},{:02}", centavos / 100, (centavos % 100).abs())
}

// ----------------------------------------------------------------------------------------------------------------
// Parâmetros
// ----------------------------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CriarNota {
    /// Título da nota.
    pub titulo: String,
    /// Texto da nota, em Markdown.
    pub corpo: Option<String>,
    /// Pasta (caminho relativo, como aparece em `listar_pastas`). Vazio = pasta padrão.
    pub pasta: Option<String>,
    /// Tags sem o `#`.
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CriarTarefa {
    pub titulo: String,
    /// Detalhes em Markdown.
    pub corpo: Option<String>,
    pub pasta: Option<String>,
    /// Prazo, AAAA-MM-DD.
    pub due_date: Option<String>,
    /// Início agendado, data e hora ISO 8601 com fuso (ex.: 2026-12-20T14:00:00-03:00).
    pub scheduled_at: Option<String>,
    /// Duração em minutos (com `scheduled_at`).
    pub duration_min: Option<i64>,
    /// `baixa`, `media` ou `alta`.
    pub prioridade: Option<String>,
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Buscar {
    /// Texto a procurar.
    pub q: String,
    /// `nota` ou `tarefa`. Vazio = os dois.
    pub tipo: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Ler {
    /// `nota` ou `tarefa`.
    pub tipo: String,
    pub id: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct EditarNota {
    pub id: String,
    pub titulo: Option<String>,
    /// Substitui o texto inteiro. Para só acrescentar, use `acrescentar_na_nota`.
    pub corpo: Option<String>,
    pub pasta: Option<String>,
    /// Substitui a lista de tags.
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Acrescentar {
    pub id: String,
    /// Texto (Markdown) colocado no fim da nota.
    pub texto: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct EditarTarefa {
    pub id: String,
    pub titulo: Option<String>,
    pub corpo: Option<String>,
    pub pasta: Option<String>,
    /// AAAA-MM-DD.
    pub due_date: Option<String>,
    /// ISO 8601 com fuso.
    pub scheduled_at: Option<String>,
    pub duration_min: Option<i64>,
    /// `baixa`, `media` ou `alta`.
    pub prioridade: Option<String>,
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Id {
    pub id: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CriarTransacao {
    /// Descrição (ex.: "Almoço").
    pub descricao: String,
    /// Valor positivo, em reais: "45,90", "1.234,56" ou "45.90".
    pub valor: String,
    /// `saida` (gasto, padrão) ou `entrada` (recebimento).
    pub tipo: Option<String>,
    /// AAAA-MM-DD. Padrão: hoje.
    pub data: Option<String>,
    /// Id da conta (de `listar_contas`). Sem ela, o Cofre usa a conta padrão, se houver.
    pub conta_id: Option<String>,
    /// Id da categoria (de `listar_categorias`). Nunca invente: se não achar, deixe vazio.
    pub categoria_id: Option<String>,
    /// Código da forma de pagamento (de `listar_formas_pagamento`).
    pub forma_pagamento: Option<String>,
    /// `efetivada` (padrão) ou `pendente`.
    pub status: Option<String>,
    pub observacoes: Option<String>,
    /// Cofre onde lançar: `pessoal` ou `equipe:<id>` (de `listar_espacos`). Vazio = o espaço escolhido na aprovação da conexão.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct BuscarTransacoes {
    /// Texto na descrição.
    pub q: Option<String>,
    /// AAAA-MM-DD.
    pub data_de: Option<String>,
    /// AAAA-MM-DD.
    pub data_ate: Option<String>,
    /// `entrada` ou `saida`.
    pub tipo: Option<String>,
    pub conta_id: Option<String>,
    pub categoria_id: Option<String>,
    /// Máximo de itens (padrão 50).
    pub limit: Option<i64>,
    /// Cofre onde buscar: `pessoal` ou `equipe:<id>` (de `listar_espacos`). Vazio = o espaço escolhido na aprovação.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct EspacoOpcional {
    /// Cofre: `pessoal` ou `equipe:<id>` (de `listar_espacos`). Vazio = o espaço escolhido na aprovação.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct IdNoCofre {
    pub id: String,
    /// Cofre: `pessoal` ou `equipe:<id>`. Vazio = o espaço escolhido na aprovação.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AnexarNoCofre {
    /// Id da transação.
    pub id: String,
    /// Caminho do arquivo no disco desta sessão.
    pub caminho: String,
    /// Cofre da transação: `pessoal` ou `equipe:<id>`. Vazio = o espaço escolhido na aprovação.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Anexar {
    /// Id da nota, tarefa ou transação.
    pub id: String,
    /// Caminho do arquivo no disco desta sessão (por exemplo, um anexo que a pessoa mandou no chat).
    pub caminho: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Arquivo {
    /// Caminho do arquivo no disco desta sessão.
    pub caminho: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct Comprovante {
    /// Caminho do arquivo (foto ou PDF) no disco desta sessão.
    pub caminho: String,
    /// `comprovante` (padrão) ou `nota_fiscal`.
    pub tipo: Option<String>,
    /// Cofre: `pessoal` ou `equipe:<id>`. Vazio = o espaço escolhido na aprovação.
    pub espaco: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ConfirmarComprovante {
    /// Id do rascunho (de `enviar_comprovante`).
    pub id: String,
    #[serde(flatten)]
    pub transacao: CriarTransacao,
}

fn corpo_transacao(t: &CriarTransacao) -> Result<Value, String> {
    let valor = centavos(&t.valor)?;
    if valor <= 0 {
        return Err("O valor precisa ser maior que zero. Para recebimento, use tipo = entrada.".to_string());
    }
    let hoje = chrono::Local::now().date_naive().to_string();
    let mut m = Map::new();
    m.insert("descricao".into(), json!(t.descricao));
    m.insert("valor_centavos".into(), json!(valor));
    m.insert("tipo".into(), json!(t.tipo.clone().unwrap_or_else(|| "saida".to_string())));
    m.insert("data".into(), json!(t.data.clone().unwrap_or(hoje)));
    por(&mut m, "conta_id", &t.conta_id);
    por(&mut m, "categoria_id", &t.categoria_id);
    por(&mut m, "forma_pagamento", &t.forma_pagamento);
    por(&mut m, "status", &t.status);
    por(&mut m, "observacoes", &t.observacoes);
    Ok(Value::Object(m))
}

// ----------------------------------------------------------------------------------------------------------------
// Servidor
// ----------------------------------------------------------------------------------------------------------------

#[derive(Clone)]
pub struct Ecos {
    cliente: Arc<Cliente>,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
}

impl Ecos {
    pub fn novo(cliente: Cliente) -> Self {
        Self { cliente: Arc::new(cliente), tool_router: Self::tool_router() }
    }

    fn link(&self, tipo: &str, id: &str) -> String {
        match tipo {
            "nota" => format!("{}/notas/{id}", self.cliente.base()),
            "tarefa" => format!("{}/tarefas/{id}", self.cliente.base()),
            _ => format!("{}/cofre/transacao/{id}", self.cliente.base()),
        }
    }
}

#[tool_router]
impl Ecos {
    #[tool(description = "Conecta ao Ecos ou mostra até quando a conexão vale. Se ainda não houver conexão, gera um código que a pessoa aprova no app do Ecos.")]
    async fn status_conexao(&self) -> Saida {
        let atual = self.cliente.get("/conexoes/atual", &[]).await;
        let cofre = self.cliente.get("/vault/config", &[]).await.ok();
        let espaco = self.cliente.espaco_padrao().await;
        saida(atual, |v| {
            let aberto = cofre.as_ref().map(|c| if c["destrancado"] == true { "destrancado" } else { "trancado" }).unwrap_or("indisponível");
            let onde = espaco.as_deref().map(|e| if e == "pessoal" { " pessoal".to_string() } else { format!(" ({e})") }).unwrap_or_default();
            format!("Conectado como {} até {}. Cofre{onde} {aberto}.", v["usuario"].as_str().unwrap_or("?"), v["expira_em"].as_str().unwrap_or("?"))
        })
    }

    #[tool(description = "Espera a pessoa aprovar o código de conexão (até ele vencer, 2 minutos). Chame logo depois de mostrar o código; quando voltar aprovado, repita o pedido original.")]
    async fn aguardar_conexao(&self) -> Saida {
        match self.cliente.aguardar().await {
            Ok(m) | Err(Falha::Aprovar(m)) => Ok(m),
            Err(Falha::Erro(m)) => Err(m),
        }
    }

    #[tool(description = "Cofre: lista os espaços (Pessoal e as equipes da pessoa) com o valor de `espaco` de cada um. Cada espaço tem o seu Cofre, com senha própria. As ferramentas do Cofre usam o espaço escolhido na aprovação; passe `espaco` para usar outro.")]
    async fn listar_espacos(&self) -> Saida {
        let r = self.cliente.get("/equipes", &[]).await;
        let padrao = self.cliente.espaco_padrao().await;
        saida(r, |v| {
            let mut linhas = vec!["pessoal — Pessoal".to_string()];
            for e in v.as_array().or_else(|| v["items"].as_array()).into_iter().flatten() {
                linhas.push(format!("equipe:{} — {}", e["id"].as_str().unwrap_or_default(), e["nome"].as_str().unwrap_or("Equipe")));
            }
            let padrao = padrao.map(|e| format!("\nPadrão desta conexão: {e}.")).unwrap_or_default();
            format!("{}{padrao}", linhas.join("\n"))
        })
    }

    #[tool(description = "Cria uma nota no Ecos. Devolve o id e o link.")]
    async fn criar_nota(&self, Parameters(p): Parameters<CriarNota>) -> Saida {
        let mut m = Map::new();
        m.insert("tipo".into(), json!("nota"));
        m.insert("titulo".into(), json!(p.titulo));
        por(&mut m, "corpo", &p.corpo);
        por(&mut m, "pasta", &p.pasta);
        m.insert("tags".into(), json!(p.tags.unwrap_or_default()));
        let r = self.cliente.json(Method::POST, "/captura", Value::Object(m)).await;
        saida(r, |v| { let id = v["id"].as_str().unwrap_or_default(); format!("Nota criada: {} (id {id}). {}", v["titulo"].as_str().unwrap_or(&p.titulo), self.link("nota", id)) })
    }

    #[tool(description = "Cria uma tarefa no Ecos (com prazo, agendamento, prioridade e tags opcionais). Devolve o id e o link.")]
    async fn criar_tarefa(&self, Parameters(p): Parameters<CriarTarefa>) -> Saida {
        let mut m = Map::new();
        m.insert("tipo".into(), json!("tarefa"));
        m.insert("titulo".into(), json!(p.titulo));
        por(&mut m, "corpo", &p.corpo);
        por(&mut m, "pasta", &p.pasta);
        por(&mut m, "due_date", &p.due_date);
        por(&mut m, "scheduled_at", &p.scheduled_at);
        por(&mut m, "duration_min", &p.duration_min);
        por(&mut m, "prioridade", &p.prioridade);
        m.insert("tags".into(), json!(p.tags.unwrap_or_default()));
        let r = self.cliente.json(Method::POST, "/captura", Value::Object(m)).await;
        saida(r, |v| { let id = v["id"].as_str().unwrap_or_default(); format!("Tarefa criada: {} (id {id}). {}", v["titulo"].as_str().unwrap_or(&p.titulo), self.link("tarefa", id)) })
    }

    #[tool(description = "Busca notas e tarefas pelo texto. Devolve ids, títulos e trechos.")]
    async fn buscar(&self, Parameters(p): Parameters<Buscar>) -> Saida {
        let r = self.cliente.get("/busca", &[("q", p.q), ("tipo", p.tipo.unwrap_or_default())]).await;
        saida(r, bonito)
    }

    #[tool(description = "Lê uma nota ou tarefa inteira pelo id (texto, tags, pasta, prazos).")]
    async fn ler(&self, Parameters(p): Parameters<Ler>) -> Saida {
        let base = if p.tipo == "tarefa" { "/tarefas" } else { "/notas" };
        saida(self.cliente.get(&format!("{base}/{}", p.id), &[]).await, bonito)
    }

    #[tool(description = "Edita uma nota: título, texto inteiro, pasta ou tags. Só os campos informados mudam.")]
    async fn editar_nota(&self, Parameters(p): Parameters<EditarNota>) -> Saida {
        let mut m = Map::new();
        por(&mut m, "titulo", &p.titulo);
        por(&mut m, "corpo", &p.corpo);
        por(&mut m, "pasta", &p.pasta);
        por(&mut m, "tags", &p.tags);
        if m.is_empty() {
            return Err("Nada para mudar.".to_string());
        }
        let r = self.cliente.json(Method::PATCH, &format!("/notas/{}", p.id), Value::Object(m)).await;
        saida(r, |_| format!("Nota atualizada. {}", self.link("nota", &p.id)))
    }

    #[tool(description = "Acrescenta texto no fim de uma nota existente, sem apagar o que já está lá.")]
    async fn acrescentar_na_nota(&self, Parameters(p): Parameters<Acrescentar>) -> Saida {
        let atual = match self.cliente.get(&format!("/notas/{}", p.id), &[]).await {
            Ok(v) => v,
            Err(f) => return saida(Err(f), |_| String::new()),
        };
        let corpo = atual["corpo"].as_str().or_else(|| atual["body"].as_str()).unwrap_or_default();
        let novo = if corpo.trim_end().is_empty() { p.texto.clone() } else { format!("{}\n\n{}", corpo.trim_end(), p.texto) };
        let mut m = Map::new();
        m.insert("corpo".into(), json!(novo));
        // Protege contra sobrescrever uma edição feita no meio do caminho.
        if let Some(versao) = atual["versao"].as_u64() {
            m.insert("base_versao".into(), json!(versao));
        }
        let r = self.cliente.json(Method::PATCH, &format!("/notas/{}", p.id), Value::Object(m)).await;
        saida(r, |_| format!("Texto acrescentado. {}", self.link("nota", &p.id)))
    }

    #[tool(description = "Edita uma tarefa: título, texto, pasta, prazo, agendamento, duração, prioridade ou tags.")]
    async fn editar_tarefa(&self, Parameters(p): Parameters<EditarTarefa>) -> Saida {
        let mut m = Map::new();
        por(&mut m, "titulo", &p.titulo);
        por(&mut m, "corpo", &p.corpo);
        por(&mut m, "pasta", &p.pasta);
        por(&mut m, "due_date", &p.due_date);
        por(&mut m, "scheduled_at", &p.scheduled_at);
        por(&mut m, "duration_min", &p.duration_min);
        por(&mut m, "prioridade", &p.prioridade);
        por(&mut m, "tags", &p.tags);
        if m.is_empty() {
            return Err("Nada para mudar.".to_string());
        }
        let r = self.cliente.json(Method::PATCH, &format!("/tarefas/{}", p.id), Value::Object(m)).await;
        saida(r, |_| format!("Tarefa atualizada. {}", self.link("tarefa", &p.id)))
    }

    #[tool(description = "Marca uma tarefa como concluída.")]
    async fn concluir_tarefa(&self, Parameters(p): Parameters<Id>) -> Saida {
        let r = self.cliente.json(Method::PATCH, &format!("/tarefas/{}/status", p.id), json!({ "status": "concluida" })).await;
        saida(r, |_| format!("Tarefa concluída. {}", self.link("tarefa", &p.id)))
    }

    #[tool(description = "Lista as pastas (para escolher onde criar notas e tarefas).")]
    async fn listar_pastas(&self) -> Saida {
        saida(self.cliente.get("/pastas", &[]).await, bonito)
    }

    #[tool(description = "Lista as tags existentes.")]
    async fn listar_tags(&self) -> Saida {
        saida(self.cliente.get("/tags", &[]).await, bonito)
    }

    #[tool(description = "Anexa um arquivo (PDF, imagem etc.) do disco desta sessão a uma nota.")]
    async fn anexar_em_nota(&self, Parameters(p): Parameters<Anexar>) -> Saida {
        let r = self.cliente.arquivo(&format!("/notas/{}/anexos", p.id), &p.caminho).await;
        saida(r, |_| format!("Arquivo anexado à nota. {}", self.link("nota", &p.id)))
    }

    #[tool(description = "Anexa um arquivo do disco desta sessão a uma tarefa.")]
    async fn anexar_em_tarefa(&self, Parameters(p): Parameters<Anexar>) -> Saida {
        let r = self.cliente.arquivo(&format!("/tarefas/{}/anexos", p.id), &p.caminho).await;
        saida(r, |_| format!("Arquivo anexado à tarefa. {}", self.link("tarefa", &p.id)))
    }

    #[tool(description = "Manda um arquivo do disco desta sessão para o Inbox do Ecos (depois a pessoa transforma em nota ou tarefa).")]
    async fn enviar_para_inbox(&self, Parameters(p): Parameters<Arquivo>) -> Saida {
        let r = self.cliente.arquivo("/inbox", &p.caminho).await;
        saida(r, |v| format!("Arquivo enviado para o Inbox. {}", bonito(v)))
    }

    #[tool(description = "Cofre: lança uma transação. ANTES de chamar, confirme com a pessoa valor, conta e categoria se houver qualquer dúvida. Precisa do Cofre destrancado.")]
    async fn criar_transacao(&self, Parameters(p): Parameters<CriarTransacao>) -> Saida {
        let corpo = corpo_transacao(&p)?;
        let r = self.cliente.json_em(p.espaco.as_deref(), Method::POST, "/vault/transacoes", corpo).await;
        saida(r, |v| {
            let id = v["id"].as_str().unwrap_or_default();
            format!("Lançado: {} de {} em {} (id {id}). {}", p.descricao, reais(v["valor_centavos"].as_i64().unwrap_or_default()), v["data"].as_str().unwrap_or_default(), self.link("transacao", id))
        })
    }

    #[tool(description = "Cofre: busca transações por texto (ignora acento e maiúscula, aceita erro de digitação), período, tipo, conta ou categoria.")]
    async fn buscar_transacoes(&self, Parameters(p): Parameters<BuscarTransacoes>) -> Saida {
        let espaco = p.espaco.as_deref();
        let limite = p.limit.unwrap_or(50);
        let texto = p.q.clone().unwrap_or_default();
        if texto.trim().is_empty() {
            let r = self
                .cliente
                .get_em(
                    espaco,
                    "/vault/transacoes",
                    &[
                        ("data_de", p.data_de.unwrap_or_default()),
                        ("data_ate", p.data_ate.unwrap_or_default()),
                        ("tipo", p.tipo.unwrap_or_default()),
                        ("conta_id", p.conta_id.unwrap_or_default()),
                        ("categoria_id", p.categoria_id.unwrap_or_default()),
                        ("limit", limite.to_string()),
                    ],
                )
                .await;
            return saida(r, bonito);
        }
        // O Cofre só filtra por texto em /vault/busca (devolve ids por relevância); as transações vêm uma a uma.
        let achados = match self
            .cliente
            .get_em(espaco, "/vault/busca", &[("q", texto), ("data_de", p.data_de.clone().unwrap_or_default()), ("data_ate", p.data_ate.clone().unwrap_or_default()), ("limit", limite.clamp(1, 100).to_string())])
            .await
        {
            Ok(v) => v,
            Err(f) => return saida(Err(f), |_| String::new()),
        };
        let mut itens = Vec::new();
        for achado in achados["items"].as_array().into_iter().flatten() {
            let Some(id) = achado["id"].as_str() else { continue };
            match self.cliente.get_em(espaco, &format!("/vault/transacoes/{id}"), &[]).await {
                Ok(t) => {
                    let confere = |campo: &str, esperado: &Option<String>| esperado.as_deref().filter(|e| !e.is_empty()).map_or(true, |e| t[campo].as_str() == Some(e));
                    if confere("tipo", &p.tipo) && confere("conta_id", &p.conta_id) && confere("categoria_id", &p.categoria_id) {
                        itens.push(t);
                    }
                }
                Err(Falha::Aprovar(m)) => return Ok(m),
                Err(Falha::Erro(_)) => {}
            }
        }
        Ok(bonito(&json!({ "items": itens })))
    }

    #[tool(description = "Cofre: lista as contas (ids e nomes) para lançar na conta certa.")]
    async fn listar_contas(&self, Parameters(p): Parameters<EspacoOpcional>) -> Saida {
        saida(self.cliente.get_em(p.espaco.as_deref(), "/vault/contas", &[]).await, bonito)
    }

    #[tool(description = "Cofre: lista as categorias (ids, nomes, tipo entrada/saida). Nunca invente uma categoria.")]
    async fn listar_categorias(&self, Parameters(p): Parameters<EspacoOpcional>) -> Saida {
        saida(self.cliente.get_em(p.espaco.as_deref(), "/vault/categorias", &[]).await, bonito)
    }

    #[tool(description = "Cofre: lista as formas de pagamento (código e nome).")]
    async fn listar_formas_pagamento(&self, Parameters(p): Parameters<EspacoOpcional>) -> Saida {
        saida(self.cliente.get_em(p.espaco.as_deref(), "/vault/formas-pagamento", &[]).await, bonito)
    }

    #[tool(description = "Cofre: envia um comprovante (foto ou PDF do disco desta sessão). Cria um rascunho e o Cofre lê o arquivo (OCR). Depois use `ler_comprovante`.")]
    async fn enviar_comprovante(&self, Parameters(p): Parameters<Comprovante>) -> Saida {
        let tipo = p.tipo.unwrap_or_else(|| "comprovante".to_string());
        let r = self.cliente.arquivo_em(p.espaco.as_deref(), &format!("/vault/comprovantes?tipo={tipo}"), &p.caminho).await;
        saida(r, |v| {
            let mut s = format!("Rascunho de comprovante criado (id {}).", v["id"].as_str().unwrap_or_default());
            if let Some(t) = v["ja_anexado_em"].as_str() {
                s.push_str(&format!(" Atenção: este mesmo arquivo já está anexado à transação {t}."));
            }
            s.push_str(" Chame `ler_comprovante` com esse id para ver o que foi lido.");
            s
        })
    }

    #[tool(description = "Cofre: mostra o rascunho de um comprovante e o que o OCR leu (valor, data, estabelecimento). Espera a leitura terminar (até ~30 s). Mostre o resultado à pessoa e confirme antes de `confirmar_comprovante`.")]
    async fn ler_comprovante(&self, Parameters(p): Parameters<IdNoCofre>) -> Saida {
        let mut ultimo = None;
        for _ in 0..15 {
            match self.cliente.get_em(p.espaco.as_deref(), &format!("/vault/comprovantes/rascunhos/{}", p.id), &[]).await {
                Ok(v) => {
                    let pronto = !matches!(v["ocr_status"].as_str(), Some("processando" | "pendente"));
                    ultimo = Some(v);
                    if pronto {
                        break;
                    }
                }
                Err(f) => return saida(Err(f), |_| String::new()),
            }
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        Ok(ultimo.map(|v| bonito(&v)).unwrap_or_default())
    }

    #[tool(description = "Cofre: transforma o rascunho de comprovante numa transação nova, com o arquivo já anexado. Use só depois de a pessoa confirmar valor, data, conta e categoria.")]
    async fn confirmar_comprovante(&self, Parameters(p): Parameters<ConfirmarComprovante>) -> Saida {
        let corpo = corpo_transacao(&p.transacao)?;
        let r = self.cliente.json_em(p.transacao.espaco.as_deref(), Method::POST, &format!("/vault/comprovantes/rascunhos/{}/confirmar", p.id), corpo).await;
        saida(r, |v| {
            let id = v["id"].as_str().or_else(|| v["transacao"]["id"].as_str()).unwrap_or_default();
            format!("Comprovante lançado: {} de {} (id {id}). {}", p.transacao.descricao, p.transacao.valor, self.link("transacao", id))
        })
    }

    #[tool(description = "Cofre: anexa um arquivo (comprovante, nota fiscal) a uma transação que já existe.")]
    async fn anexar_em_transacao(&self, Parameters(p): Parameters<AnexarNoCofre>) -> Saida {
        let r = self.cliente.arquivo_em(p.espaco.as_deref(), &format!("/vault/transacoes/{}/anexos", p.id), &p.caminho).await;
        saida(r, |_| format!("Arquivo anexado à transação. {}", self.link("transacao", &p.id)))
    }
}

#[tool_handler]
impl ServerHandler for Ecos {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("ecos-mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
            "Ferramentas do Ecos (notas, tarefas e Cofre da pessoa). Na primeira chamada sem conexão, a ferramenta devolve um \
             código: mostre-o à pessoa exatamente como veio, chame `aguardar_conexao` e, aprovado, repita o pedido. \
             Sempre devolva os links do que foi criado. Antes de lançar uma transação, confirme valor, conta e categoria \
             quando houver dúvida, e nunca invente categoria ou conta: use `listar_contas` e `listar_categorias`. \
             Cada espaço (Pessoal e cada equipe) tem o seu Cofre, com senha própria: as ferramentas do Cofre usam o espaço escolhido \
             na aprovação; use `listar_espacos` e o parâmetro `espaco` para ir a outro. \
             Não há como excluir nada por aqui; se a pessoa pedir, diga que é pelo app.",
        )
    }
}

#[cfg(test)]
mod testes {
    use super::centavos;

    #[test]
    fn valores_em_reais_viram_centavos() {
        for (texto, esperado) in [("45", 4500), ("45,9", 4590), ("45,90", 4590), ("R$ 1.234,56", 123456), ("45.90", 4590), ("1.234", 123400), ("0,05", 5), ("1.234.567,8", 123456780)] {
            assert_eq!(centavos(texto), Ok(esperado), "{texto}");
        }
        assert!(centavos("abc").is_err());
        assert!(centavos("1,234").is_err(), "três casas depois da vírgula é ambíguo");
    }
}
