import type Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/admin';

// Preço em US$ por 1 milhão de tokens (tabela oficial da Anthropic).
const PRECOS: Record<string, { entrada: number; saida: number }> = {
  'claude-sonnet-4-6': { entrada: 3, saida: 15 },
};

export function calcularCustoUsd(modelo: string, usage: Anthropic.Usage): number {
  const preco = PRECOS[modelo];
  if (!preco) return 0;
  const cacheEscrita = usage.cache_creation_input_tokens ?? 0;
  const cacheLeitura = usage.cache_read_input_tokens ?? 0;
  return (
    usage.input_tokens * preco.entrada
    + cacheEscrita * preco.entrada * 1.25
    + cacheLeitura * preco.entrada * 0.1
    + usage.output_tokens * preco.saida
  ) / 1_000_000;
}

export async function registrarUsoIA(params: {
  rota: string;
  tipo?: string;
  modelo: string;
  usage: Anthropic.Usage;
  sucesso: boolean;
  userId?: string | null;
}): Promise<number> {
  const custo = calcularCustoUsd(params.modelo, params.usage);
  const { error } = await supabaseAdmin.from('uso_ia').insert({
    rota: params.rota,
    tipo: params.tipo ?? null,
    modelo: params.modelo,
    user_id: params.userId ?? null,
    input_tokens: params.usage.input_tokens,
    output_tokens: params.usage.output_tokens,
    cache_creation_tokens: params.usage.cache_creation_input_tokens ?? 0,
    cache_read_tokens: params.usage.cache_read_input_tokens ?? 0,
    custo_usd: custo,
    sucesso: params.sucesso,
  });
  if (error) console.error('[uso-ia] falha ao registrar consumo:', error.message);
  return custo;
}
