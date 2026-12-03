-- Resumo do cartão da tarefa (descrição curta, subtarefas, anexos, links) em JSON, calculado no reindex a partir do
-- arquivo. Antes, `GET /tarefas` abria o .md de cada tarefa da página para montá-lo (250–700 ms por página no Docker
-- do Windows). NULL = ainda não calculado (a rota cai na leitura do arquivo até o próximo reindex).
ALTER TABLE tarefa ADD COLUMN resumo_cartao TEXT;
