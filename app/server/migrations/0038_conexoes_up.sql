-- Conexões aprovadas por aparelho (MCP do Claude): token opaco de vida curta (até 24h), guardado só como hash.
-- O pedido em si (código de 2 minutos) vive só em memória; aqui fica o que foi aprovado, para listar e revogar.
CREATE TABLE conexao (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  origem TEXT NOT NULL,
  nome TEXT NOT NULL,
  criada_em TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  revogada_em TEXT,
  ultimo_uso_em TEXT
);
CREATE INDEX idx_conexao_usuario ON conexao(usuario_id);

-- Nova categoria de aviso `conexoes` (pedido de conexão do Claude). O CHECK da categoria só muda reconstruindo as
-- tabelas. A ordem evita que o DROP apague em cascata a fila de push: a fila nova aponta para a tabela nova, e o
-- RENAME reescreve essa referência para `notificacao`.
CREATE TABLE notificacao_nova (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuario (id) ON DELETE CASCADE,
  categoria TEXT NOT NULL CHECK (categoria IN ('cofre', 'agenda', 'equipes', 'sync', 'conexoes')),
  titulo TEXT NOT NULL,
  corpo TEXT NOT NULL,
  lida INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  chave TEXT,
  acao_url TEXT
);
INSERT INTO notificacao_nova (id, usuario_id, categoria, titulo, corpo, lida, criado_em, chave, acao_url)
  SELECT id, usuario_id, categoria, titulo, corpo, lida, criado_em, chave, acao_url FROM notificacao;

CREATE TABLE push_fila_nova (
  id TEXT PRIMARY KEY,
  notificacao_id TEXT NOT NULL REFERENCES notificacao_nova (id) ON DELETE CASCADE,
  dispositivo_id TEXT NOT NULL REFERENCES dispositivo (id) ON DELETE CASCADE,
  estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'falhou', 'cancelado')),
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_tentativa_em TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  ultimo_erro TEXT,
  criado_em TEXT NOT NULL
);
INSERT INTO push_fila_nova (id, notificacao_id, dispositivo_id, estado, tentativas, proxima_tentativa_em, expira_em, ultimo_erro, criado_em)
  SELECT id, notificacao_id, dispositivo_id, estado, tentativas, proxima_tentativa_em, expira_em, ultimo_erro, criado_em FROM push_fila;

DROP TABLE push_fila;
DROP TABLE notificacao;
ALTER TABLE notificacao_nova RENAME TO notificacao;
ALTER TABLE push_fila_nova RENAME TO push_fila;
CREATE INDEX idx_notificacao_usuario_lida ON notificacao (usuario_id, lida);
CREATE UNIQUE INDEX idx_notificacao_chave ON notificacao (usuario_id, chave) WHERE chave IS NOT NULL;
CREATE INDEX idx_push_fila_pendente ON push_fila (estado, proxima_tentativa_em);
CREATE INDEX idx_push_fila_dispositivo ON push_fila (dispositivo_id);

CREATE TABLE notificacao_preferencia_nova (
  usuario_id TEXT NOT NULL REFERENCES usuario (id) ON DELETE CASCADE,
  categoria TEXT NOT NULL CHECK (categoria IN ('cofre', 'agenda', 'equipes', 'sync', 'conexoes')),
  caixa INTEGER NOT NULL DEFAULT 1,
  push INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (usuario_id, categoria)
);
INSERT INTO notificacao_preferencia_nova SELECT usuario_id, categoria, caixa, push FROM notificacao_preferencia;
DROP TABLE notificacao_preferencia;
ALTER TABLE notificacao_preferencia_nova RENAME TO notificacao_preferencia;
