-- Tamanho do arquivo de cada item, gravado no reindex a partir do texto já lido. Antes o `/grafico` fazia um
-- `stat` por item no disco das notas (2-3 s no Docker do Windows). NULL = ainda não calculado.
ALTER TABLE nota ADD COLUMN tamanho_bytes INTEGER;
ALTER TABLE tarefa ADD COLUMN tamanho_bytes INTEGER;
ALTER TABLE evento ADD COLUMN tamanho_bytes INTEGER;
