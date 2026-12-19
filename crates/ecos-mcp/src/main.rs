//! `ecos-mcp`: servidor MCP por stdio. O Claude abre este programa; ele fala com o Ecos (`ECOS_URL`) usando uma
//! conexão que a pessoa aprova num aparelho já logado, com um código de 2 minutos e validade de até 24h.
//!
//! Variáveis: `ECOS_USUARIO` (obrigatória: nome de usuário no Ecos), `ECOS_URL` (padrão `http://ecos-vps:4090`),
//! `ECOS_ORIGEM` (`pc` ou `nuvem`), `ECOS_NOME` (como a conexão aparece na tela; padrão "Claude") e `ECOS_PROXY`
//! (opcional, ex. `socks5h://127.0.0.1:1055` quando o Tailscale roda em modo userspace na nuvem).
//!
//! Nada vai para stdout além do protocolo MCP: avisos saem em stderr.

mod cliente;
mod ferramentas;

use rmcp::ServiceExt;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cfg = match cliente::Config::do_ambiente() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("ecos-mcp: {e}");
            std::process::exit(2);
        }
    };
    let servidor = ferramentas::Ecos::novo(cliente::Cliente::novo(cfg)?);
    let rodando = servidor.serve(rmcp::transport::stdio()).await?;
    rodando.waiting().await?;
    Ok(())
}
