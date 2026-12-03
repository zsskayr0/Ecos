//! Seção `## Conexões` no fim do corpo: onde o Canvas grava as ligações feitas arrastando de um cartão a outro.
//!
//! O link vira um item de lista `- [[nota:Título]]` (ou `tarefa:`, ou o caminho de um arquivo) nessa seção, que é
//! criada no fim do corpo se faltar. Desligar remove só a linha da seção — um link escrito no meio do texto nunca é
//! apagado pelo Canvas (`Remocao::NoTexto`): a pessoa decide editando o texto.

use crate::wikilink::{extract_refs, normalizar_titulo, parse_referencia, Referencia, TipoItem};

pub const TITULO_SECAO: &str = "Conexões";

/// Para onde a ligação aponta.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Alvo {
    Item { tipo: TipoItem, titulo: String },
    /// Caminho relativo ao espaço (`Pasta/arquivo.pdf`).
    Arquivo { caminho: String },
}

impl Alvo {
    /// Texto entre `[[` e `]]`. `None` se o título não cabe num wikilink (`]`, `|`, quebra de linha ou vazio).
    pub fn texto_link(&self) -> Option<String> {
        let (prefixo, t) = match self {
            Alvo::Item { tipo: TipoItem::Nota, titulo } => ("nota:", titulo.trim()),
            Alvo::Item { tipo: TipoItem::Tarefa, titulo } => ("tarefa:", titulo.trim()),
            Alvo::Arquivo { caminho } => ("", caminho.trim()),
        };
        if t.is_empty() || t.contains(['[', ']', '|', '\n', '\r']) {
            return None;
        }
        Some(format!("{prefixo}{t}"))
    }

    fn casa(&self, r: &Referencia) -> bool {
        match self {
            Alvo::Item { tipo, titulo } => r.tipo.map_or(true, |t| t == *tipo) && normalizar_titulo(&r.titulo) == normalizar_titulo(titulo),
            Alvo::Arquivo { caminho } => r.tipo.is_none() && normalizar_titulo(&r.titulo) == normalizar_titulo(caminho),
        }
    }
}

fn eh_titulo_secao(linha: &str) -> bool {
    let t = linha.trim();
    let Some(resto) = t.strip_prefix("## ") else { return false };
    resto.trim().eq_ignore_ascii_case(TITULO_SECAO) || normalizar_titulo(resto) == normalizar_titulo(TITULO_SECAO)
}

fn eh_titulo(linha: &str) -> bool {
    let t = linha.trim_start();
    let n = t.chars().take_while(|c| *c == '#').count();
    (1..=6).contains(&n) && t[n..].starts_with(' ')
}

/// Faixa de linhas `[ini, fim)` da (última) seção Conexões, `ini` = linha do título.
fn faixa_secao(linhas: &[&str]) -> Option<(usize, usize)> {
    let ini = linhas.iter().rposition(|l| eh_titulo_secao(l))?;
    let fim = linhas[ini + 1..].iter().position(|l| eh_titulo(l)).map_or(linhas.len(), |p| ini + 1 + p);
    Some((ini, fim))
}

/// Referência de uma linha de lista que é SÓ um wikilink (`- [[x]]`, `* [[x|apelido]]`).
fn referencia_da_linha(linha: &str) -> Option<Referencia> {
    let t = linha.trim();
    let t = t.strip_prefix("- ").or_else(|| t.strip_prefix("* "))?.trim();
    let dentro = t.strip_prefix("[[")?.strip_suffix("]]")?;
    if dentro.contains("]]") || dentro.contains("[[") {
        return None;
    }
    parse_referencia(dentro.split('|').next().unwrap_or(dentro))
}

/// Acrescenta a ligação. `None` = já existe (na seção ou em qualquer lugar do texto) ou o título não cabe num link.
pub fn adicionar(corpo: &str, alvo: &Alvo) -> Option<String> {
    let link = alvo.texto_link()?;
    if extract_refs(corpo).iter().any(|r| alvo.casa(r)) {
        return None;
    }
    let item = format!("- [[{link}]]");
    let linhas: Vec<&str> = corpo.lines().collect();
    if let Some((ini, fim)) = faixa_secao(&linhas) {
        // Depois do último item não vazio da seção.
        let ultimo = (ini + 1..fim).rev().find(|&i| !linhas[i].trim().is_empty()).unwrap_or(ini);
        let mut out: Vec<String> = linhas.iter().map(|s| s.to_string()).collect();
        if ultimo == ini {
            out.insert(ini + 1, String::new());
            out.insert(ini + 2, item);
        } else {
            out.insert(ultimo + 1, item);
        }
        let mut texto = out.join("\n");
        if corpo.ends_with('\n') || fim == linhas.len() {
            texto.push('\n');
        }
        return Some(texto);
    }
    let base = corpo.trim_end();
    Some(if base.is_empty() { format!("## {TITULO_SECAO}\n\n{item}\n") } else { format!("{base}\n\n## {TITULO_SECAO}\n\n{item}\n") })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Remocao {
    /// Corpo novo, sem a(s) linha(s) da seção (e sem a seção, se esvaziou).
    Removido(String),
    /// O link existe, mas no texto (fora da seção): o Canvas não apaga.
    NoTexto,
    /// Não há link para o alvo.
    Ausente,
}

pub fn remover(corpo: &str, alvo: &Alvo) -> Remocao {
    let linhas: Vec<&str> = corpo.lines().collect();
    if let Some((ini, fim)) = faixa_secao(&linhas) {
        let tirar: Vec<usize> = (ini + 1..fim).filter(|&i| referencia_da_linha(linhas[i]).is_some_and(|r| alvo.casa(&r))).collect();
        if !tirar.is_empty() {
            let mut out: Vec<&str> = linhas.iter().enumerate().filter(|(i, _)| !tirar.contains(i)).map(|(_, l)| *l).collect();
            // Seção vazia (só linhas em branco até o próximo título) some junto com o título.
            let fim_novo = fim - tirar.len();
            if out[ini + 1..fim_novo].iter().all(|l| l.trim().is_empty()) {
                out.drain(ini..fim_novo);
            }
            let mut texto = out.join("\n").trim_end().to_string();
            if !texto.is_empty() {
                texto.push('\n');
            }
            return Remocao::Removido(texto);
        }
    }
    if extract_refs(corpo).iter().any(|r| alvo.casa(r)) {
        Remocao::NoTexto
    } else {
        Remocao::Ausente
    }
}

#[cfg(test)]
mod testes {
    use super::*;

    fn nota(t: &str) -> Alvo {
        Alvo::Item { tipo: TipoItem::Nota, titulo: t.into() }
    }

    #[test]
    fn cria_a_secao_no_fim_e_nao_duplica() {
        let c = adicionar("Texto da nota.\n", &nota("Plano")).unwrap();
        assert_eq!(c, "Texto da nota.\n\n## Conexões\n\n- [[nota:Plano]]\n");
        let c2 = adicionar(&c, &Alvo::Item { tipo: TipoItem::Tarefa, titulo: "Ligar".into() }).unwrap();
        assert_eq!(c2, "Texto da nota.\n\n## Conexões\n\n- [[nota:Plano]]\n- [[tarefa:Ligar]]\n");
        assert_eq!(adicionar(&c2, &nota(" plano ")), None, "mesmo alvo (sem caixa) não repete");
        assert_eq!(adicionar("", &nota("A")).unwrap(), "## Conexões\n\n- [[nota:A]]\n");
    }

    #[test]
    fn link_ja_escrito_no_texto_conta_como_existente() {
        assert_eq!(adicionar("Veja [[Plano|o plano]] amanhã.", &nota("Plano")), None);
        // Dentro de código não é link.
        assert!(adicionar("`[[Plano]]`", &nota("Plano")).is_some());
    }

    #[test]
    fn secao_no_meio_recebe_o_item_antes_do_proximo_titulo() {
        let c = "Intro\n\n## Conexões\n\n- [[nota:A]]\n\n## Depois\n\nfim\n";
        assert_eq!(adicionar(c, &nota("B")).unwrap(), "Intro\n\n## Conexões\n\n- [[nota:A]]\n- [[nota:B]]\n\n## Depois\n\nfim\n");
    }

    #[test]
    fn titulo_que_nao_cabe_em_link_e_recusado() {
        assert_eq!(nota("a|b").texto_link(), None);
        assert_eq!(adicionar("x", &nota("a]]b")), None);
        assert_eq!(adicionar("x", &nota("   ")), None);
    }

    #[test]
    fn remove_so_da_secao_e_apaga_a_secao_vazia() {
        let c = "Texto.\n\n## Conexões\n\n- [[nota:Plano]]\n";
        assert_eq!(remover(c, &nota("plano")), Remocao::Removido("Texto.\n".into()));
        let c = "Texto.\n\n## Conexões\n\n- [[nota:A]]\n- [[B]]\n";
        assert_eq!(remover(c, &nota("B")), Remocao::Removido("Texto.\n\n## Conexões\n\n- [[nota:A]]\n".into()));
        // Prefixo de tarefa não casa com nota.
        assert_eq!(remover("## Conexões\n\n- [[tarefa:X]]\n", &nota("X")), Remocao::Ausente);
    }

    #[test]
    fn link_no_meio_do_texto_nao_e_apagado() {
        assert_eq!(remover("Veja [[Plano]].", &nota("Plano")), Remocao::NoTexto);
        let c = "Veja [[Plano]].\n\n## Conexões\n\n- [[nota:Outra]]\n";
        assert_eq!(remover(c, &nota("Plano")), Remocao::NoTexto);
        assert_eq!(remover("nada", &nota("Plano")), Remocao::Ausente);
    }

    #[test]
    fn secao_seguida_de_outra_secao_some_sem_comer_a_seguinte() {
        let c = "A\n\n## Conexões\n\n- [[nota:X]]\n\n## Fim\n\nz\n";
        assert_eq!(remover(c, &nota("X")), Remocao::Removido("A\n\n## Fim\n\nz\n".into()));
    }

    #[test]
    fn arquivo_usa_o_caminho_sem_prefixo() {
        let a = Alvo::Arquivo { caminho: "Docs/contrato.pdf".into() };
        let c = adicionar("x", &a).unwrap();
        assert!(c.ends_with("- [[Docs/contrato.pdf]]\n"));
        assert_eq!(remover(&c, &a), Remocao::Removido("x\n".into()));
    }
}
