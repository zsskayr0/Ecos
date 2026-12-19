-- Volta sem reconstruir: as tabelas de aviso continuam aceitando a categoria `conexoes` (inofensivo para o binário
-- antigo); os avisos e preferências dela saem.
DELETE FROM notificacao WHERE categoria = 'conexoes';
DELETE FROM notificacao_preferencia WHERE categoria = 'conexoes';
DROP TABLE IF EXISTS conexao;
