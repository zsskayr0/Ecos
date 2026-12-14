//! Inbox: guardar, listar, baixar e apagar; fora das listas de notas e invisível para outra pessoa.

mod comum;

use axum::http::StatusCode;
use comum::*;

#[tokio::test]
async fn guarda_como_chegou_sem_virar_nota_e_so_o_dono_ve() {
    let e = nova();
    let (_, admin) = e.admin("diogo").await;
    let (_, outra) = e.pessoa(&admin, "ana").await;

    let (st, a) = e.enviar_arquivo("/api/v1/inbox", &admin, "plano.md", b"# Plano").await;
    assert_eq!(st, StatusCode::OK, "{a}");
    let (_, b) = e.enviar_arquivo("/api/v1/inbox", &admin, "plano.md", b"# Outro").await;
    assert_eq!(b["nome"], "plano (2).md");

    let (_, lista) = e.chamar("GET", "/api/v1/inbox", Some(&admin), None).await;
    assert_eq!(lista["itens"].as_array().unwrap().len(), 2, "{lista}");
    let (_, notas) = e.chamar("GET", "/api/v1/notas?todas_as_pastas=true", Some(&admin), None).await;
    assert!(notas["items"].as_array().unwrap().is_empty(), "arquivo no Inbox não é nota: {notas}");

    let (_, da_outra) = e.chamar("GET", "/api/v1/inbox", Some(&outra), None).await;
    assert!(da_outra["itens"].as_array().unwrap().is_empty());
    let (st, _) = e.chamar("DELETE", "/api/v1/inbox/plano.md", Some(&outra), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = e.chamar("GET", "/api/v1/inbox/..%2F..%2F.espaco", Some(&admin), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, _) = e.chamar("DELETE", "/api/v1/inbox/plano.md", Some(&admin), None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, lista) = e.chamar("GET", "/api/v1/inbox", Some(&admin), None).await;
    assert_eq!(lista["itens"].as_array().unwrap().len(), 1);
}
