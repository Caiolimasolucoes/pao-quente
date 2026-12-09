import { type NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@/lib/supabase/server';
import { registrarUsoIA } from '@/lib/uso-ia';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MODELO = 'claude-sonnet-4-6';

const CATEGORIAS_COMPRA = 'Mercearia, Laticínios, Carnes, Bebidas, Confeitaria, Embalagens, Ovos / Aves, Biscoitos, Produção';

const CATEGORIAS_BOLETO_FALLBACK = [
  { nome: 'Compra de Insumos', subcategorias: ['Embalagens', 'Mercearia', 'Produção'] },
  { nome: 'Folha de Pagamento', subcategorias: ['Salários', 'Pró Labore', 'Encargos', 'Férias / 13º'] },
  { nome: 'Despesas ADM', subcategorias: ['Aluguel', 'Energia Elétrica', 'Água e Esgoto', 'Internet', 'Segurança', 'Contabilidade', 'Sistema'] },
  { nome: 'Impostos', subcategorias: ['Simples Nacional', 'ISS', 'IPTU', 'Alvará'] },
  { nome: 'Manutenção', subcategorias: ['Equipamentos', 'Instalações', 'Veículos'] },
  { nome: 'Investimento', subcategorias: ['Equipamentos', 'Obras / Reformas', 'Marketing'] },
  { nome: 'Despesas Financeiras', subcategorias: ['Juros', 'Taxas Bancárias', 'IOF'] },
];

function montarPrompt(categoriasBoleto: { nome: string; subcategorias: string[] | null }[], hoje: string) {
  const listaBoleto = categoriasBoleto
    .map(c => `- ${c.nome}${c.subcategorias?.length ? `: ${c.subcategorias.join(', ')}` : ''}`)
    .join('\n');

  return `Você é um assistente especializado em extrair dados financeiros de fotos de recibos e comprovantes de uma padaria chamada "Pão Quente".

Data de hoje: ${hoje}. Recibos costumam ser recentes; se o ano estiver ilegível ou abreviado, use o ano mais provável perto de hoje.

## Se o tipo for "entrada" (faturamento diário):
Você receberá uma foto de um Relatório Resumido da máquina de cartões SICOOB (ou similar). Extraia:

1. A DATA do relatório (formato YYYY-MM-DD)
2. O TOTAL DE FATURAMENTO: se houver um "tot." ou "Total" manuscrito, use esse valor. Caso contrário, calcule: total_maquina + dinheiro_manuscrito
3. Os MEIOS DE PAGAMENTO:
   - pix: valor do PIX no relatório
   - visa: soma Visa Crédito + Visa Voucher
   - mastercard: soma Mastercard Crédito + Mastercard Voucher
   - elo: soma Elo Crédito + Elo Voucher
   - debito: total Débito (todas as bandeiras) + valor de "Mag." (segunda maquininha) se houver + Amex se houver
   - dinheiro: calcule como faturamento_total - (pix + visa + mastercard + elo + debito)
4. OBSERVAÇÕES: anote qualquer texto manuscrito relevante (saídas, deduções, nomes, etc.)

IMPORTANTE: O TOTAL impresso no relatório INCLUI o PIX. Ou seja: Total = Crédito + Débito + Voucher + PIX.
Se houver "Mag. + XX" manuscrito, é o total de uma segunda maquininha - some ao débito.
Se houver "Dinh. + XX", "Free - XX", "Koch - XX" etc., são anotações de dinheiro em caixa e deduções.
Se houver DUAS máquinas/recibos na mesma foto, some os valores de ambos.

## Se o tipo for "despesa":
Você receberá uma foto de nota fiscal, cupom fiscal, boleto ou anotação manuscrita. Extraia:

1. A DATA (formato YYYY-MM-DD)
2. O FORNECEDOR (nome da loja/empresa no cabeçalho, ou a pessoa que recebeu)
3. A CATEGORIA DO BOLETO e SUBCATEGORIA, escolhendo EXATAMENTE uma destas:
${listaBoleto}
4. Somente se a categoria for "Compra de Insumos" e houver itens identificáveis: cada ITEM com produto, quantidade, unidade (KG/L/UN/DZ/CX/PC), valor_unitario, valor_total e categoria (uma de: ${CATEGORIAS_COMPRA}). Para outras categorias, "itens" deve ser [].
5. O VALOR TOTAL da despesa
6. OBSERVAÇÕES: anote textos manuscritos (pagamentos, nomes, forma de pagamento, etc.)

Exemplos: nota de supermercado/atacado → Compra de Insumos; frete de mercadoria → Compra de Insumos (sem itens); pagamento a funcionário → Folha de Pagamento / Salários; retirada do dono → Folha de Pagamento / Pró Labore; conta de luz → Despesas ADM / Energia Elétrica.

Responda SEMPRE em JSON válido, sem markdown, sem \`\`\`. Use este formato:

Para ENTRADA:
{"tipo":"faturamento","data":"YYYY-MM-DD","valor":0.00,"meios":{"pix":0,"visa":0,"mastercard":0,"elo":0,"debito":0,"dinheiro":0},"observacoes":""}

Para DESPESA:
{"tipo":"despesa","data":"YYYY-MM-DD","fornecedor":"","categoria_boleto":"Compra de Insumos","sub_categoria":"Mercearia","itens":[{"produto":"","quantidade":null,"unidade":"UN","valor_unitario":null,"valor_total":0.00,"categoria":"Mercearia"}],"valor_total":0.00,"observacoes":""}`;
}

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
  const hoje = new Date().toISOString().slice(0, 10);

  try {
    const client = new Anthropic({ apiKey });

    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 4096,
      system: montarPrompt(categoriasBoleto.length ? categoriasBoleto : CATEGORIAS_BOLETO_FALLBACK, hoje),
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
