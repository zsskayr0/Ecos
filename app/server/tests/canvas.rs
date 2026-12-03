//! Canvas: ligar e desligar itens arrastando (seção `## Conexões`), tags, link escrito no texto e isolamento.

mod comum;

use axum::http::StatusCode;
use comum::*;
use serde_json::{json, Value};

async fn criar(e: &Instancia, rota: &str, token: &str, corpo: Value) -> String {
    let (st, r) = e.chamar("POST", rota, Some(token), Some(corpo)).await;
    assert_eq!(st, StatusCode::OK, "{rota}: {r}");
    r["id"].as_str().unwrap().to_string()
}

async fn corpo(e: &Instancia, rota: &str, token: &str) -> Value {
    let (st, r) = e.chamar("GET", rota, Some(token), None).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    r
}

async fn ligar(e: &Instancia, token: &str, rota: &str, origem: Value, destino: Value) -> (StatusCode, Value) {
    e.chamar("POST", rota, Some(token), Some(json!({ "origem": origem, "destino": destino }))).await
}

#[tokio::test]
async fn ligar_grava_na_secao_conexoes_e_vira_aresta_do_grafico() {
    let e = nova();
    let (_, a) = e.admin("ana").await;
    let n1 = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "Plano", "corpo": "Texto original." })).await;
    let t1 = criar(&e, "/api/v1/tarefas", &a, json!({ "titulo": "Ligar pro banco" })).await;

    let (st, r) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": n1 }), json!({ "tipo": "tarefa", "id": t1 })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["ja_existia"], false);
    let n = corpo(&e, &format!("/api/v1/notas/{n1}"), &a).await;
    assert_eq!(n["corpo"], "Texto original.\n\n## Conexões\n\n- [[tarefa:Ligar pro banco]]\n");

    // O índice já enxerga a ligação.
    let (_, g) = e.chamar("GET", "/api/v1/grafico", Some(&a), None).await;
    assert!(g["arestas"].as_array().unwrap().iter().any(|x| x["origem"] == n1.as_str() && x["destino"] == t1.as_str() && x["tipo"] == "wikilink"), "{g}");

    // De novo: não duplica.
    let (_, r) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": n1 }), json!({ "tipo": "tarefa", "id": t1 })).await;
    assert_eq!(r["ja_existia"], true);

    // Desligar a partir da outra ponta também acha (A cita B).
    let (st, r) = ligar(&e, &a, "/api/v1/canvas/desconectar", json!({ "tipo": "tarefa", "id": t1 }), json!({ "tipo": "nota", "id": n1 })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["removida"], true);
    let n = corpo(&e, &format!("/api/v1/notas/{n1}"), &a).await;
    assert_eq!(n["corpo"], "Texto original.\n");
}

#[tokio::test]
async fn tag_entra_e_sai_do_item_e_link_no_texto_nao_e_apagado() {
    let e = nova();
    let (_, a) = e.admin("ana").await;
    let n1 = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "A" })).await;
    let n2 = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "B", "corpo": "Veja [[A]] depois." })).await;

    // Origem tag, destino nota: a escrita vai para a nota.
    let (st, r) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "tag", "id": "tag:projeto" }), json!({ "tipo": "nota", "id": n1 })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let n = corpo(&e, &format!("/api/v1/notas/{n1}"), &a).await;
    assert!(n["tags"].as_array().unwrap().iter().any(|t| t == "projeto"), "{n}");
    let (_, r) = ligar(&e, &a, "/api/v1/canvas/desconectar", json!({ "tipo": "nota", "id": n1 }), json!({ "tipo": "tag", "id": "tag:projeto" })).await;
    assert_eq!(r["removida"], true);
    let n = corpo(&e, &format!("/api/v1/notas/{n1}"), &a).await;
    assert!(n["tags"].as_array().unwrap().is_empty(), "{n}");

    // B → A está escrito no texto: 409 com o item dono do link, e o texto continua igual.
    let (st, r) = ligar(&e, &a, "/api/v1/canvas/desconectar", json!({ "tipo": "nota", "id": n2 }), json!({ "tipo": "nota", "id": n1 })).await;
    assert_eq!(st, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["details"]["motivo"], "LINK_NO_TEXTO", "{r}");
    assert_eq!(r["details"]["item"]["id"], n2.as_str());
    let n = corpo(&e, &format!("/api/v1/notas/{n2}"), &a).await;
    assert_eq!(n["corpo"], "Veja [[A]] depois.");

    // Ligar o que já está no texto não duplica.
    let (_, r) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": n2 }), json!({ "tipo": "nota", "id": n1 })).await;
    assert_eq!(r["ja_existia"], true);
}

#[tokio::test]
async fn nao_liga_o_que_a_pessoa_nao_ve_nem_tag_com_tag() {
    let e = nova();
    let (_, a) = e.admin("ana").await;
    let (_, b) = e.pessoa(&a, "bia").await;
    let na = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "Da Ana" })).await;
    let nb = criar(&e, "/api/v1/notas", &b, json!({ "titulo": "Da Bia" })).await;

    let (st, _) = ligar(&e, &b, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": nb }), json!({ "tipo": "nota", "id": na })).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "a nota da Ana não existe para a Bia");
    let (st, _) = ligar(&e, &b, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": na }), json!({ "tipo": "nota", "id": nb })).await;
    assert!(st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN, "{st}");
    let (st, _) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "tag", "id": "x" }), json!({ "tipo": "tag", "id": "y" })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, _) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "nota", "id": na }), json!({ "tipo": "nota", "id": na })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let n = corpo(&e, &format!("/api/v1/notas/{na}"), &a).await;
    assert_eq!(n["corpo"], "");
}

#[tokio::test]
async fn grafico_do_canvas_traz_arquivos_anexos_e_links_para_arquivo() {
    let e = nova();
    let (_, a) = e.admin("ana").await;
    let n1 = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "Contrato", "corpo": "Ver [[Docs/contrato.pdf]] e [[foto.png]]." })).await;
    // Achar a pasta física do espaço pelo arquivo da nota.
    let nota = corpo(&e, &format!("/api/v1/notas/{n1}"), &a).await;
    let rel = nota["caminho_arquivo"].as_str().unwrap();
    let dir_espaco = e.raiz.join(rel.split('/').next().unwrap());
    std::fs::create_dir_all(dir_espaco.join("Docs")).unwrap();
    std::fs::write(dir_espaco.join("Docs/contrato.pdf"), b"%PDF").unwrap();
    std::fs::create_dir_all(dir_espaco.join("_anexos").join(&n1)).unwrap();
    std::fs::write(dir_espaco.join("_anexos").join(&n1).join("foto.png"), b"png").unwrap();

    // Sem o parâmetro, nada muda (o gráfico antigo não recebe arquivos).
    let (_, g) = e.chamar("GET", "/api/v1/grafico", Some(&a), None).await;
    assert!(!g["nos"].as_array().unwrap().iter().any(|n| n["tipo"] == "arquivo"));

    let (st, g) = e.chamar("GET", "/api/v1/grafico?incluir_arquivos=true", Some(&a), None).await;
    assert_eq!(st, StatusCode::OK, "{g}");
    let nos = g["nos"].as_array().unwrap();
    let pdf = nos.iter().find(|n| n["caminho"] == "Docs/contrato.pdf").expect("pdf");
    assert_eq!((pdf["tipo"].as_str(), pdf["pasta"].as_str()), (Some("arquivo"), Some("Docs")));
    let foto = nos.iter().find(|n| n["titulo"] == "foto.png").expect("anexo");
    assert_eq!(foto["pasta"], "", "anexo aparece na pasta do item dono");
    let tem = |o: &str, d: &Value, t: &str| g["arestas"].as_array().unwrap().iter().any(|x| x["origem"] == o && x["destino"] == d["id"] && x["tipo"] == t);
    assert!(tem(&n1, foto, "anexo"), "{g}");
    assert!(tem(&n1, pdf, "wikilink"), "{g}");
    assert!(tem(&n1, foto, "wikilink"), "nome solto e único também resolve: {g}");
    assert!(!nos.iter().any(|n| n["titulo"].as_str().is_some_and(|t| t.ends_with(".md")) && n["tipo"] == "arquivo"));

    // Ligar a um arquivo pelo canvas grava o caminho na seção Conexões.
    let n2 = criar(&e, "/api/v1/notas", &a, json!({ "titulo": "Outra" })).await;
    let (st, r) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "arquivo", "id": "Docs/contrato.pdf" }), json!({ "tipo": "nota", "id": n2 })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let n = corpo(&e, &format!("/api/v1/notas/{n2}"), &a).await;
    assert!(n["corpo"].as_str().unwrap().ends_with("- [[Docs/contrato.pdf]]\n"), "{n}");
    let (_, g) = e.chamar("GET", "/api/v1/grafico?incluir_arquivos=true", Some(&a), None).await;
    assert!(g["arestas"].as_array().unwrap().iter().any(|x| x["origem"] == n2.as_str() && x["destino"] == pdf["id"]), "{g}");
    let (st, _) = ligar(&e, &a, "/api/v1/canvas/conectar", json!({ "tipo": "arquivo", "id": "../fora.txt" }), json!({ "tipo": "nota", "id": n2 })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn mesa_guarda_e_esquece_itens_por_pessoa() {
    let e = nova();
    let (_, a) = e.admin("ana").await;
    let put = |corpo: Value| { let a = a.clone(); let e = &e; async move { e.chamar("PUT", "/api/v1/canvas/layout", Some(&a), Some(corpo)).await } };
    let (st, r) = put(json!({ "contexto": "mesa:todos", "modo": "livre", "posicoes": { "n1": { "x": 1.0, "y": 2.0 }, "n2": { "x": 3.0, "y": 4.0 } } })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let (st, r) = put(json!({ "contexto": "mesa:todos", "modo": "livre", "remover": ["n1"] })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["removidas"], 1);
    let l = corpo(&e, "/api/v1/canvas/layout?contexto=mesa:todos&modo=livre", &a).await;
    let pos = l["posicoes"].as_object().unwrap();
    assert!(!pos.contains_key("n1") && pos.contains_key("n2"), "{l}");
}
