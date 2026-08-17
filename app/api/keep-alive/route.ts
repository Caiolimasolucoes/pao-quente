import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

// Supabase free tier pausa o projeto após 7 dias sem atividade no banco.
// Este cron roda diariamente e faz uma leitura real para manter o projeto ativo.
export async function GET() {
  const { count, error } = await supabaseAdmin
    .from('unidades')
    .select('*', { count: 'exact', head: true });

  if (error) {
    console.error('[keep-alive]', error.message);
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, unidades: count, at: new Date().toISOString() });
}
