import { type NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@/lib/supabase/server';
import { registrarUsoIA } from '@/lib/uso-ia';
import { CATEGORIAS_BOLETO_FALLBACK, montarPrompt } from '@/lib/lancamento-foto/prompt';
import { hojeISO } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const MODELO = 'claude-sonnet-4-6';

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'ANTHROPIC_API_KEY não configurada. Adicione a chave no .env.local (e nas variáveis da Vercel).' },
      { status: 500 },
    );
  }

  let body: { image: string; tipo: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 });
  }

  const { image, tipo } = body;
  if (!image || (tipo !== 'entrada' && tipo !== 'despesa')) {
    return NextResponse.json({ error: 'Campos image e tipo (entrada/despesa) são obrigatórios' }, { status: 400 });
  }

  const { data: catBoleto } = await supabase.from('categorias_boleto').select('nome, subcategorias').order('nome');
  const categoriasBoleto = (catBoleto ?? []).filter(c => c.nome !== 'Teste Boleto');
  const hoje = hojeISO();

  try {
    const client = new Anthropic({ apiKey });

    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 8000,
      // O prompt é igual em todas as fotos do dia: fica em cache por 5 min e as fotos seguintes
      // pagam só 10% dele. Nada que muda por foto pode entrar aqui (a imagem vem depois).
      system: [{
        type: 'text',
        text: montarPrompt(categoriasBoleto.length ? categoriasBoleto : CATEGORIAS_BOLETO_FALLBACK, hoje),
        cache_control: { type: 'ephemeral' },
      }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: `Tipo: ${tipo}. Analise esta foto e extraia os dados financeiros no formato JSON especificado.` },
          ],
        },
      ],
    });

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map(b => b.text)
      .join('');

    let dados: Record<string, unknown> | null = null;
    if (response.stop_reason !== 'max_tokens') {
      const inicio = text.indexOf('{');
      const fim = text.lastIndexOf('}');
      try {
        if (inicio >= 0 && fim > inicio) dados = JSON.parse(text.slice(inicio, fim + 1));
      } catch {
        dados = null;
      }
    }

    const custo_usd = await registrarUsoIA({
      rota: 'processar-foto',
      tipo,
      modelo: MODELO,
      usage: response.usage,
      sucesso: dados !== null,
      userId: user.id,
    });
    const _uso = {
      modelo: MODELO,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      custo_usd,
    };

    if (response.stop_reason === 'max_tokens') {
      return NextResponse.json({ error: 'A nota tem itens demais para ler de uma vez. Tente fotografar em partes.', _uso }, { status: 500 });
    }
    if (!dados) {
      return NextResponse.json({ error: 'Não foi possível interpretar a resposta da IA', raw: text, _uso }, { status: 500 });
    }
    return NextResponse.json({ ...dados, _uso });
  } catch (err) {
    console.error('[api/processar-foto]', err);
    return NextResponse.json(
      { error: (err instanceof Error && err.message) || 'Erro ao processar foto' },
      { status: 500 },
    );
  }
}
