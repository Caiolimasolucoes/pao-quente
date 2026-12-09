-- Patch: registro de consumo da IA (tokens e custo por chamada)
-- Execute no Supabase → SQL Editor → New Query

CREATE TABLE IF NOT EXISTS uso_ia (
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  criado_em              TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id                UUID,
  rota                   TEXT NOT NULL,
  tipo                   TEXT,
  modelo                 TEXT NOT NULL,
  input_tokens           INTEGER NOT NULL DEFAULT 0,
  output_tokens          INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens      INTEGER NOT NULL DEFAULT 0,
  custo_usd              NUMERIC(12, 6) NOT NULL DEFAULT 0,
  sucesso                BOOLEAN NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS uso_ia_criado_em_idx ON uso_ia (criado_em);

ALTER TABLE uso_ia ENABLE ROW LEVEL SECURITY;

-- Gravação é feita só pelo servidor (service role); usuários logados apenas consultam.
DROP POLICY IF EXISTS "autenticados leem uso_ia" ON uso_ia;
CREATE POLICY "autenticados leem uso_ia" ON uso_ia
  FOR SELECT TO authenticated USING (true);
