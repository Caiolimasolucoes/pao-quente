-- Patch: liga boletos às notas (produtos), guarda o código de barras, marca ajustes automáticos
-- e cria a tabela das análises dos Insights Financeiros
-- Execute no Supabase → SQL Editor → New Query → Run (pode rodar mais de uma vez sem problema)

ALTER TABLE boletos ADD COLUMN IF NOT EXISTS codigo_barras   TEXT;
ALTER TABLE boletos ADD COLUMN IF NOT EXISTS nota_id         TEXT;
ALTER TABLE boletos ADD COLUMN IF NOT EXISTS fornecedor_cnpj TEXT;
ALTER TABLE boletos ADD COLUMN IF NOT EXISTS numero_nota     TEXT;

ALTER TABLE compras ADD COLUMN IF NOT EXISTS nota_id           TEXT;
ALTER TABLE compras ADD COLUMN IF NOT EXISTS numero_nota       TEXT;
ALTER TABLE compras ADD COLUMN IF NOT EXISTS ajuste_automatico TEXT;

CREATE INDEX IF NOT EXISTS compras_nota_id_idx ON compras (nota_id);
CREATE INDEX IF NOT EXISTS boletos_nota_id_idx ON boletos (nota_id);

-- Impede lançar o mesmo boleto (mesmo código) duas vezes.
CREATE UNIQUE INDEX IF NOT EXISTS boletos_codigo_barras_unico
  ON boletos (codigo_barras) WHERE codigo_barras IS NOT NULL AND codigo_barras <> '';

-- Liga as compras já lançadas ao boleto da mesma nota (mesmo fornecedor, unidade e data),
-- apenas quando existe exatamente um boleto vinculado nessa combinação.
WITH pares AS (
  SELECT b.id AS boleto_id, b.unidade_id, b.fornecedor, b.vencimento
  FROM boletos b
  WHERE b.vinculado_compra = true
    AND b.nota_id IS NULL
    AND (
      SELECT count(*) FROM boletos b2
      WHERE b2.vinculado_compra = true
        AND b2.unidade_id = b.unidade_id
        AND b2.fornecedor = b.fornecedor
        AND b2.vencimento = b.vencimento
    ) = 1
)
UPDATE compras c
SET nota_id = 'nf-' || p.boleto_id
FROM pares p
WHERE c.nota_id IS NULL
  AND c.unidade_id = p.unidade_id
  AND c.fornecedor = p.fornecedor
  AND c.data = p.vencimento;

UPDATE boletos b
SET nota_id = 'nf-' || b.id
WHERE b.nota_id IS NULL
  AND EXISTS (SELECT 1 FROM compras c WHERE c.nota_id = 'nf-' || b.id);

-- Insights Financeiros: análises da IA geradas no dia 1 (mês anterior) e no dia 15 (parcial do mês).
CREATE TABLE IF NOT EXISTS insights_ia (
  id              TEXT PRIMARY KEY,
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT now(),
  tipo            TEXT NOT NULL,          -- 'mensal' | 'parcial'
  periodo_inicio  DATE NOT NULL,
  periodo_fim     DATE NOT NULL,
  titulo          TEXT NOT NULL,
  insights        JSONB NOT NULL DEFAULT '[]'::jsonb,
  analise         TEXT NOT NULL DEFAULT '',
  dados           JSONB,
  modelo          TEXT
);

CREATE INDEX IF NOT EXISTS insights_ia_criado_em_idx ON insights_ia (criado_em DESC);

ALTER TABLE insights_ia ENABLE ROW LEVEL SECURITY;

-- Gravação só pelo servidor (service role); usuários logados apenas consultam.
DROP POLICY IF EXISTS "autenticados leem insights_ia" ON insights_ia;
CREATE POLICY "autenticados leem insights_ia" ON insights_ia
  FOR SELECT TO authenticated USING (true);

NOTIFY pgrst, 'reload schema';
