import { type NextRequest, NextResponse } from 'next/server';
import { gerarAnalise, type TipoAnalise } from '@/lib/insights-service';
import { hojeBR } from '@/lib/insights-datas';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * GET /api/gerar-insights — só o agendamento da Vercel (vercel.json, dias 1 e 15 às 6h de Brasília).
 * Exige Authorization: Bearer <CRON_SECRET>. Sem o segredo configurado, ninguém gera (evita custo).
 *
 *  - dia 1  → análise 'mensal'  (fechamento do mês anterior)
 *  - dia 15 → análise 'parcial' (dias 1 a 14 do mês)
 *  - outros dias → não faz nada
 *
 * Para testes (com o mesmo segredo): ?tipo=mensal|parcial  ?refazer=1  ?simular=1 (sem IA, sem custo)
 */
export async function GET(request: NextRequest) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || request.headers.get('authorization') !== `Bearer ${segredo}`) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const pedido = params.get('tipo');
  let tipo: TipoAnalise | null = pedido === 'mensal' || pedido === 'parcial' ? pedido : null;
  if (!tipo) {
    const { dia } = hojeBR();
    tipo = dia === 1 ? 'mensal' : dia === 15 ? 'parcial' : null;
  }
  if (!tipo) return NextResponse.json({ ok: true, ignorado: 'A análise roda só nos dias 1 e 15.' });

  try {
    const resultado = await gerarAnalise(tipo, {
      refazer: params.get('refazer') === '1',
      simular: params.get('simular') === '1',
    });
    return NextResponse.json({ ok: true, ...resultado });
  } catch (error) {
    console.error('[api/gerar-insights]', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Falha ao gerar insights' },
      { status: 500 },
    );
  }
}
