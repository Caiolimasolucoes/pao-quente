-- Patch: liga boletos às notas (produtos), guarda o código de barras e marca ajustes automáticos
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

NOTIFY pgrst, 'reload schema';
