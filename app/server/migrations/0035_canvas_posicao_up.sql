-- Canvas: onde cada pessoa deixou cada cartão/moldura. Por pessoa, contexto (espaço ou "todos") e modo de agrupamento
-- (livre / grupo / subgrupo), porque cada modo tem seu próprio arranjo. Nos modos de grupo a posição é relativa à
-- moldura dona; `chave` = id do item, `g:<espaço>|<pasta>` para moldura.
CREATE TABLE canvas_posicao (
  usuario_id TEXT NOT NULL REFERENCES usuario (id) ON DELETE CASCADE,
  contexto TEXT NOT NULL,
  modo TEXT NOT NULL,
  chave TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  atualizado_em TEXT NOT NULL,
  PRIMARY KEY (usuario_id, contexto, modo, chave)
);
