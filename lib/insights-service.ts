import Anthropic from '@anthropic-ai/sdk';
import type { Insight, TipoInsight } from '@/types';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { registrarUsoIA } from '@/lib/uso-ia';
import {
  MESES_NOME, hojeBR, iso, diasNoMes, mesAnterior, type DataBR,
} from '@/lib/insights-datas';

/**
 * Insights Financeiros — gerados só 2 vezes por mês, pelo agendamento da Vercel:
 *  - dia 1  → 'mensal':  fechamento do mês anterior inteiro
 *  - dia 15 → 'parcial': dias 1 a 14 do mês corrente (como está indo o mês)
 * Os números vêm do banco, com o MESMO cálculo do Resumo (faturamento_diario + boletos por
 * vencimento). Cada análise fica gravada em `insights_ia`; abrir a tela só lê, sem custo.
 */

export type TipoAnalise = 'mensal' | 'parcial';

const MODELO = 'claude-sonnet-4-6';

// ── Mesmo mapeamento de categorias do Resumo (app/dashboard/page.tsx) ──────────
const CAT_KEY: Record<string, keyof Despesas> = {
  'compra de insumos': 'compra_insumos', 'folha de pagamento': 'folha_pagamento',
  'impostos': 'impostos', 'despesas adm': 'despesas_adm', 'manutenção': 'manutencao',
  'investimento': 'investimento', 'pró labore': 'pro_labore', 'pro labore': 'pro_labore',
  'retira sócio': 'retira_socio', 'retira socio': 'retira_socio',
  'insumos': 'compra_insumos', 'encargos': 'impostos', 'outros': 'outros',
};
const SUBCAT_KEY: Record<string, keyof Despesas> = {
  'folha de pagamento': 'folha_pagamento', 'pró labore': 'pro_labore', 'pro labore': 'pro_labore',
  'retira sócio': 'retira_socio', 'retira socio': 'retira_socio',
  'simples nacional': 'impostos', 'fgts': 'impostos', 'inss': 'impostos',
  'manutenção': 'manutencao', 'investimento': 'investimento', 'despesas adm': 'despesas_adm',
};

interface Despesas {
  compra_insumos: number; folha_pagamento: number; impostos: number; despesas_adm: number;
  manutencao: number; investimento: number; pro_labore: number; retira_socio: number; outros: number;
}
const CAMPOS_DESPESA: (keyof Despesas)[] = [
  'compra_insumos', 'folha_pagamento', 'impostos', 'despesas_adm',
  'manutencao', 'investimento', 'pro_labore', 'retira_socio', 'outros',
];

export interface LinhaDRE extends Despesas {
  faturamento: number;
  dias_com_faturamento: number;
  despesas_total: number;
  lucro: number;
  cmv_pct: number | null;      // compra de insumos / faturamento
  pessoal_pct: number | null;  // (folha + pró labore) / faturamento
  margem_pct: number | null;   // lucro / faturamento
  /** boletos com categoria que o Resumo não soma (ex.: Despesas Financeiras) */
  fora_do_dre: number;
}

export interface DRE { consolidado: LinhaDRE; por_unidade: Record<string, LinhaDRE> }

export interface Periodo { inicio: string; fim: string; rotulo: string; dias: number }

/** O que fica gravado em insights_ia.dados — também é o contexto enviado à IA. */
export interface DadosAnalise {
  tipo: TipoAnalise;
  gerado_em_brasilia: string;
  periodo: Periodo;
  dre: DRE;
  comparacoes: { rotulo: string; periodo: Periodo; dre: DRE }[];
  metas: {
    faturamento_mensal: number | null;
    lucro_mensal: number | null;
    /** no parcial: meta proporcional aos dias analisados */
    faturamento_periodo: number | null;
    lucro_periodo: number | null;
    limites_pct: Record<string, number>; // ex.: compraInsumos: 40
  };
  projecao_mes?: {
    dias_no_mes: number;
    faturamento_projetado: number;
    despesas_ja_lancadas_no_mes: number; // boletos com vencimento no mês inteiro
    lucro_projetado: number;
    a_vencer_ate_fim_do_mes: { total: number; quantidade: number; por_categoria: Record<string, number> };
  };
  compras: {
    total: number;
    por_categoria: Record<string, number>;
    principais_fornecedores: { fornecedor: string; total: number }[];
    variacao_de_preco: { produto: string; antes: number; agora: number; variacao_pct: number }[];
  };
  boletos_em_atraso: { quantidade: number; total: number; maiores: { fornecedor: string; valor: number; vencimento: string }[] };
  avisos_de_dados: string[];
}

export interface AnaliseSalva {
  id: string;
  criado_em: string;
  tipo: TipoAnalise;
  periodo_inicio: string;
  periodo_fim: string;
  titulo: string;
  insights: Insight[];
  analise: string;
  dados: DadosAnalise | null;
  modelo: string | null;
}

// ── utilidades ────────────────────────────────────────────────────────────────
const arred = (v: number) => Math.round(v * 100) / 100;
const pct = (parte: number, total: number) => (total > 0 ? Math.round((parte / total) * 1000) / 10 : null);
const chave = (s: unknown) => String(s ?? '').toLowerCase().trim();

type Resultado = { data: unknown[] | null; error: { message: string } | null };

/** Busca todas as linhas (o banco devolve no máximo 1000 por vez). */
async function buscarTudo<T>(consulta: (de: number, ate: number) => PromiseLike<Resultado>): Promise<T[]> {
  const todas: T[] = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await consulta(de, de + 999);
    if (error) throw new Error(error.message);
    const lote = (data ?? []) as T[];
    todas.push(...lote);
    if (lote.length < 1000) break;
  }
  return todas;
}

interface FatRow { unidade_id: string; data: string; valor: number }
interface BolRow {
  unidade_id: string; fornecedor: string | null; categoria: string | null; sub_categoria: string | null;
  valor: number; vencimento: string | null; status: string | null;
}
interface CompraRow {
  unidade_id: string; data: string; produto: string | null; fornecedor: string | null;
  categoria: string | null; quantidade: number | null; valor_total: number | null;
}

function buscarFaturamento(inicio: string, fim: string) {
  return buscarTudo<FatRow>((de, ate) => supabaseAdmin.from('faturamento_diario')
    .select('unidade_id,data,valor').gte('data', inicio).lte('data', fim).order('data').range(de, ate));
}
function buscarBoletos(inicio: string, fim: string) {
  return buscarTudo<BolRow>((de, ate) => supabaseAdmin.from('boletos')
    .select('unidade_id,fornecedor,categoria,sub_categoria,valor,vencimento,status')
    .gte('vencimento', inicio).lte('vencimento', fim).order('vencimento').range(de, ate));
}
function buscarCompras(inicio: string, fim: string) {
  return buscarTudo<CompraRow>((de, ate) => supabaseAdmin.from('compras')
    .select('unidade_id,data,produto,fornecedor,categoria,quantidade,valor_total')
    .gte('data', inicio).lte('data', fim).order('data').range(de, ate));
}

function campoDoBoleto(b: BolRow): keyof Despesas | undefined {
  const sk = chave(b.sub_categoria);
  return (sk && SUBCAT_KEY[sk]) || CAT_KEY[chave(b.categoria)];
}

function linhaVazia(): LinhaDRE {
  return {
    faturamento: 0, dias_com_faturamento: 0,
    compra_insumos: 0, folha_pagamento: 0, impostos: 0, despesas_adm: 0, manutencao: 0,
    investimento: 0, pro_labore: 0, retira_socio: 0, outros: 0,
    despesas_total: 0, lucro: 0, cmv_pct: null, pessoal_pct: null, margem_pct: null, fora_do_dre: 0,
  };
}

function fecharLinha(l: LinhaDRE, dias: Set<string>): LinhaDRE {
  l.dias_com_faturamento = dias.size;
  l.despesas_total = CAMPOS_DESPESA.reduce((a, c) => a + l[c], 0);
  l.lucro = l.faturamento - l.despesas_total;
  for (const c of [...CAMPOS_DESPESA, 'faturamento', 'despesas_total', 'lucro', 'fora_do_dre'] as const) {
    l[c] = arred(l[c]);
  }
  l.cmv_pct = pct(l.compra_insumos, l.faturamento);
  l.pessoal_pct = pct(l.folha_pagamento + l.pro_labore, l.faturamento);
  l.margem_pct = pct(l.lucro, l.faturamento);
  return l;
}

function calcularDRE(fat: FatRow[], bol: BolRow[], nomes: Record<string, string>): DRE {
  const linhas: Record<string, LinhaDRE> = {};
  const dias: Record<string, Set<string>> = {};
  const total = linhaVazia();
  const diasTotal = new Set<string>();
  const de = (uid: string) => {
    if (!linhas[uid]) { linhas[uid] = linhaVazia(); dias[uid] = new Set(); }
    return linhas[uid];
  };

  for (const f of fat) {
    const v = Number(f.valor) || 0;
    de(f.unidade_id).faturamento += v;
    total.faturamento += v;
    if (v > 0) { dias[f.unidade_id].add(f.data); diasTotal.add(f.data); }
  }
  for (const b of bol) {
    const v = Number(b.valor) || 0;
    const campo = campoDoBoleto(b);
    const l = de(b.unidade_id);
    if (campo) { l[campo] += v; total[campo] += v; } else { l.fora_do_dre += v; total.fora_do_dre += v; }
  }

  const por_unidade: Record<string, LinhaDRE> = {};
  for (const [uid, l] of Object.entries(linhas)) {
    por_unidade[nomes[uid] ?? `Unidade ${uid}`] = fecharLinha(l, dias[uid]);
  }
  return { consolidado: fecharLinha(total, diasTotal), por_unidade };
}

function periodoDoMes(ano: number, mes: number, ateDia?: number): Periodo {
  const ultimo = diasNoMes(ano, mes);
  const fimDia = Math.min(ateDia ?? ultimo, ultimo);
  const nome = `${MESES_NOME[mes - 1]}/${ano}`;
  return {
    inicio: iso(ano, mes, 1),
    fim: iso(ano, mes, fimDia),
    rotulo: fimDia === ultimo ? nome : `${nome} (dias 1 a ${fimDia})`,
    dias: fimDia,
  };
}

async function dreDoPeriodo(p: Periodo, nomes: Record<string, string>): Promise<DRE> {
  const [fat, bol] = await Promise.all([buscarFaturamento(p.inicio, p.fim), buscarBoletos(p.inicio, p.fim)]);
  return calcularDRE(fat, bol, nomes);
}

function somarPor<T>(itens: T[], chaveDe: (i: T) => string, valorDe: (i: T) => number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of itens) {
    const k = chaveDe(i) || 'Sem nome';
    out[k] = arred((out[k] ?? 0) + valorDe(i));
  }
  return out;
}

function resumoCompras(agora: CompraRow[], antes: CompraRow[]): DadosAnalise['compras'] {
  const valor = (c: CompraRow) => Number(c.valor_total) || 0;
  const porForn = somarPor(agora.filter(c => c.fornecedor && c.fornecedor !== '-'), c => c.fornecedor!.trim(), valor);

  // Preço médio por produto (total ÷ quantidade) nos dois períodos.
  const precoMedio = (lista: CompraRow[]) => {
    const acc: Record<string, { nome: string; total: number; qtd: number }> = {};
    for (const c of lista) {
      const q = Number(c.quantidade) || 0;
      const k = chave(c.produto);
      if (!k || q <= 0) continue;
      acc[k] ??= { nome: c.produto!.trim(), total: 0, qtd: 0 };
      acc[k].total += valor(c);
      acc[k].qtd += q;
    }
    return acc;
  };
  const pa = precoMedio(antes);
  const pn = precoMedio(agora);
  const variacao = Object.entries(pn)
    .filter(([k]) => pa[k])
    .map(([k, n]) => {
      const vAntes = pa[k].total / pa[k].qtd;
      const vAgora = n.total / n.qtd;
      return { produto: n.nome, antes: arred(vAntes), agora: arred(vAgora), variacao_pct: Math.round(((vAgora - vAntes) / vAntes) * 1000) / 10 };
    })
    .filter(v => Number.isFinite(v.variacao_pct) && Math.abs(v.variacao_pct) >= 5)
    .sort((a, b) => Math.abs(b.variacao_pct) - Math.abs(a.variacao_pct))
    .slice(0, 10);

  return {
    total: arred(agora.reduce((a, c) => a + valor(c), 0)),
    por_categoria: somarPor(agora, c => c.categoria?.trim() ?? '', valor),
    principais_fornecedores: Object.entries(porForn)
      .map(([fornecedor, total]) => ({ fornecedor, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8),
    variacao_de_preco: variacao,
  };
}

async function boletosEmAtraso(hoje: string): Promise<DadosAnalise['boletos_em_atraso']> {
  const lista = await buscarTudo<BolRow>((de, ate) => supabaseAdmin.from('boletos')
    .select('unidade_id,fornecedor,categoria,sub_categoria,valor,vencimento,status')
    .lt('vencimento', hoje).neq('status', 'pago').order('vencimento').range(de, ate));
  return {
    quantidade: lista.length,
    total: arred(lista.reduce((a, b) => a + (Number(b.valor) || 0), 0)),
    maiores: [...lista]
      .sort((a, b) => (Number(b.valor) || 0) - (Number(a.valor) || 0))
      .slice(0, 5)
      .map(b => ({ fornecedor: b.fornecedor ?? '—', valor: arred(Number(b.valor) || 0), vencimento: b.vencimento ?? '' })),
  };
}

// ── montagem dos dados ───────────────────────────────────────────────────────
export async function montarDados(tipo: TipoAnalise, hoje: DataBR = hojeBR()): Promise<DadosAnalise> {
  const { data: unids, error: errU } = await supabaseAdmin.from('unidades').select('id,nome');
  if (errU) throw new Error(errU.message);
  const nomes: Record<string, string> = Object.fromEntries((unids ?? []).map(u => [String(u.id), String(u.nome)]));
  const hojeIso = iso(hoje.ano, hoje.mes, hoje.dia);

  let periodo: Periodo;
  const comparacoes: { rotulo: string; periodo: Periodo }[] = [];
  let periodoComprasAntes: Periodo;

  if (tipo === 'mensal') {
    const m = mesAnterior(hoje.ano, hoje.mes);
    periodo = periodoDoMes(m.ano, m.mes);
    const mm = mesAnterior(m.ano, m.mes);
    const antes = periodoDoMes(mm.ano, mm.mes);
    comparacoes.push({ rotulo: 'mês anterior', periodo: antes });
    comparacoes.push({ rotulo: 'mesmo mês do ano passado', periodo: periodoDoMes(m.ano - 1, m.mes) });
    periodoComprasAntes = antes;
  } else {
    // Parcial: do dia 1 até ontem (no agendamento do dia 15 = dias 1 a 14).
    const ateDia = Math.max(1, hoje.dia - 1);
    periodo = periodoDoMes(hoje.ano, hoje.mes, ateDia);
    const m = mesAnterior(hoje.ano, hoje.mes);
    const mesmosDias = periodoDoMes(m.ano, m.mes, ateDia);
    comparacoes.push({ rotulo: 'mesmos dias do mês anterior', periodo: mesmosDias });
    comparacoes.push({ rotulo: 'mês anterior inteiro', periodo: periodoDoMes(m.ano, m.mes) });
    periodoComprasAntes = mesmosDias;
  }

  const [dre, dresComp, comprasAgora, comprasAntes, atraso, metasRes] = await Promise.all([
    dreDoPeriodo(periodo, nomes),
    Promise.all(comparacoes.map(c => dreDoPeriodo(c.periodo, nomes))),
    buscarCompras(periodo.inicio, periodo.fim),
    buscarCompras(periodoComprasAntes.inicio, periodoComprasAntes.fim),
    boletosEmAtraso(hojeIso),
    supabaseAdmin.from('metas').select('tipo,categoria_key,periodo,ano,valor,percentual,unidade_id')
      .eq('ano', Number(periodo.inicio.slice(0, 4))).is('unidade_id', null),
  ]);

  // Metas (consolidado)
  const metas = metasRes.data ?? [];
  const metaMensal = (t: string) => {
    const m = metas.find(x => x.tipo === t && x.periodo === 'mensal');
    if (m?.valor != null) return Number(m.valor);
    const a = metas.find(x => x.tipo === t && x.periodo === 'anual');
    return a?.valor != null ? arred(Number(a.valor) / 12) : null;
  };
  const fatMes = metaMensal('faturamento');
  const lucroMes = metaMensal('lucro');
  const [anoP, mesP] = periodo.inicio.split('-').map(Number);
  const proporcao = periodo.dias / diasNoMes(anoP, mesP);
  const limites: Record<string, number> = {};
  for (const m of metas) {
    if (m.tipo === 'despesa' && m.categoria_key && m.percentual != null) limites[m.categoria_key] = Number(m.percentual);
  }

  const dados: DadosAnalise = {
    tipo,
    gerado_em_brasilia: hojeIso,
    periodo,
    dre,
    comparacoes: comparacoes.map((c, i) => ({ ...c, dre: dresComp[i] })),
    metas: {
      faturamento_mensal: fatMes,
      lucro_mensal: lucroMes,
      faturamento_periodo: fatMes == null ? null : arred(fatMes * proporcao),
      lucro_periodo: lucroMes == null ? null : arred(lucroMes * proporcao),
      limites_pct: limites,
    },
    compras: resumoCompras(comprasAgora, comprasAntes),
    boletos_em_atraso: atraso,
    avisos_de_dados: [],
  };

  // Projeção do mês (só no parcial)
  if (tipo === 'parcial') {
    const dm = diasNoMes(anoP, mesP);
    const mesInteiro = periodoDoMes(anoP, mesP);
    const bolMes = await buscarBoletos(mesInteiro.inicio, mesInteiro.fim);
    const dreMes = calcularDRE([], bolMes, nomes).consolidado;
    // Projeção por unidade: média dos dias com faturamento lançado × dias do mês.
    let projetado = 0;
    for (const l of Object.values(dre.por_unidade)) {
      if (l.dias_com_faturamento > 0) projetado += (l.faturamento / l.dias_com_faturamento) * dm;
    }
    const aVencer = bolMes.filter(b => (b.vencimento ?? '') > periodo.fim && chave(b.status) !== 'pago');
    dados.projecao_mes = {
      dias_no_mes: dm,
      faturamento_projetado: arred(projetado),
      despesas_ja_lancadas_no_mes: dreMes.despesas_total,
      lucro_projetado: arred(projetado - dreMes.despesas_total),
      a_vencer_ate_fim_do_mes: {
        total: arred(aVencer.reduce((a, b) => a + (Number(b.valor) || 0), 0)),
        quantidade: aVencer.length,
        por_categoria: somarPor(aVencer, b => b.categoria?.trim() ?? '', b => Number(b.valor) || 0),
      },
    };
  }

  // Avisos sobre dados incompletos (para a IA não tirar conclusão errada)
  const avisos = dados.avisos_de_dados;
  for (const nomeU of Object.values(nomes)) {
    const l = dre.por_unidade[nomeU];
    if (!l || l.faturamento === 0) {
      avisos.push(`${nomeU}: nenhum faturamento lançado em ${periodo.rotulo}.`);
    } else if (l.dias_com_faturamento < periodo.dias - 3) {
      avisos.push(`${nomeU}: faturamento lançado em só ${l.dias_com_faturamento} de ${periodo.dias} dias.`);
    }
    if (l && l.faturamento > 0 && l.despesas_total === 0) {
      avisos.push(`${nomeU}: nenhuma despesa (boleto) lançada no período — o lucro aparece maior do que é.`);
    } else if (l && l.faturamento > 0 && l.despesas_total < l.faturamento * 0.3) {
      avisos.push(`${nomeU}: despesas lançadas são só ${String(pct(l.despesas_total, l.faturamento)).replace('.', ',')}% do faturamento — provavelmente faltam boletos; o lucro real deve ser bem menor.`);
    }
  }
  if (dre.consolidado.fora_do_dre > 0) {
    avisos.push(`R$ ${dre.consolidado.fora_do_dre.toFixed(2)} em boletos com categoria que não entra no DRE (ex.: Despesas Financeiras).`);
  }
  for (const c of dados.comparacoes) {
    if (c.dre.consolidado.faturamento === 0) avisos.push(`Sem faturamento lançado em ${c.periodo.rotulo} — comparação com ${c.rotulo} não é possível.`);
  }

  return dados;
}

// ── IA ────────────────────────────────────────────────────────────────────────
const INSTRUCOES = `Você é o analista financeiro da padaria "Pão Quente" (Brasil), que tem mais de uma unidade.
Você recebe os números REAIS do sistema em JSON e escreve uma análise curta e prática para o dono, que não é da área financeira.

Como os números foram calculados (igual à tela Resumo do sistema):
- faturamento = soma das vendas diárias lançadas;
- despesas = boletos com vencimento dentro do período, por categoria;
- lucro = faturamento − despesas; cmv_pct = compra de insumos ÷ faturamento; pessoal_pct = (folha + pró-labore) ÷ faturamento; margem_pct = lucro ÷ faturamento.
- limites_pct são as metas da empresa em % do faturamento (compraInsumos = CMV, folhaPagamento = pessoal).

Regras:
- Use SOMENTE os números do JSON. Não invente valores nem médias de mercado que não estejam lá.
- Leia "avisos_de_dados": se faltar lançamento, diga isso claramente em vez de tirar conclusão (ex.: "lucro alto porque ainda faltam boletos").
- Tipo "mensal" = fechamento do mês. Tipo "parcial" = primeira quinzena: fale do ritmo, da projeção e do que ainda vai vencer no mês, e diga o que fazer nos próximos 15 dias.
- Compare com os períodos de "comparacoes" quando houver dados.
- Valores em reais no formato brasileiro (R$ 12.345,67) e percentuais com vírgula (41,2%).
- Linguagem simples, direta, sem jargão.

Responda SOMENTE com um JSON válido, sem texto fora dele:
{
  "insights": [
    { "id": "1", "tipo": "alerta" | "atencao" | "positivo",
      "titulo": "frase direta, até 90 caracteres",
      "descricao": "o que aconteceu e o que fazer, com os números, até 220 caracteres",
      "valor": "número de destaque, ex.: 41,2% do faturamento ou R$ 12.800",
      "categoria": "Faturamento | Custos | Compras | Pessoal | Lucro | Unidades | Pagamentos | Dados" }
  ],
  "analise": "3 a 5 parágrafos separados por \\n\\n, com **negrito** nos números importantes: visão geral, unidades, pontos de atenção, recomendações práticas."
}
Gere de 4 a 8 insights, os mais importantes primeiro.`;

async function chamarClaude(dados: DadosAnalise): Promise<{ insights: Insight[]; analise: string }> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const msg = await client.messages.create({
    model: MODELO,
    max_tokens: 4096,
    system: INSTRUCOES,
    messages: [{ role: 'user', content: `Dados (${dados.tipo}, ${dados.periodo.rotulo}):\n${JSON.stringify(dados)}` }],
  });

  const raw = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('');
  const inicio = raw.indexOf('{');
  const fim = raw.lastIndexOf('}');

  try {
    if (msg.stop_reason === 'max_tokens' || inicio < 0 || fim <= inicio) throw new Error('resposta incompleta');
    const r = JSON.parse(raw.slice(inicio, fim + 1)) as { insights?: unknown; analise?: unknown };
    const tipos: TipoInsight[] = ['alerta', 'atencao', 'positivo'];
    const insights: Insight[] = (Array.isArray(r.insights) ? r.insights : [])
      .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
      .filter(i => tipos.includes(i.tipo as TipoInsight) && typeof i.titulo === 'string')
      .slice(0, 10)
      .map((i, n) => ({
        id: String(n + 1),
        tipo: i.tipo as TipoInsight,
        titulo: String(i.titulo),
        descricao: String(i.descricao ?? ''),
        valor: i.valor ? String(i.valor) : undefined,
        categoria: String(i.categoria ?? ''),
      }));
    if (!insights.length) throw new Error('sem insights');
    await registrarUsoIA({ rota: 'gerar-insights', tipo: dados.tipo, modelo: MODELO, usage: msg.usage, sucesso: true });
    return { insights, analise: typeof r.analise === 'string' ? r.analise.trim() : '' };
  } catch (e) {
    await registrarUsoIA({ rota: 'gerar-insights', tipo: dados.tipo, modelo: MODELO, usage: msg.usage, sucesso: false });
    throw new Error(`Falha ao ler a resposta da IA (${e instanceof Error ? e.message : 'erro'})`);
  }
}

function tituloDe(d: DadosAnalise): string {
  return d.tipo === 'mensal' ? `Fechamento de ${d.periodo.rotulo}` : `Parcial de ${d.periodo.rotulo}`;
}

export type ResultadoGeracao =
  | { status: 'ja_existe'; id: string }
  | { status: 'simulado'; id: string; titulo: string; dados: DadosAnalise }
  | { status: 'gerado'; id: string; titulo: string; insights: number };

/**
 * Gera e grava a análise do tipo pedido. Não repete se já existir (a não ser com `refazer`).
 * `simular` monta os números e devolve sem chamar a IA (sem custo) — para conferência.
 */
export async function gerarAnalise(
  tipo: TipoAnalise,
  opcoes: { refazer?: boolean; simular?: boolean; hoje?: DataBR } = {},
): Promise<ResultadoGeracao> {
  const hoje = opcoes.hoje ?? hojeBR();
  const dados = await montarDados(tipo, hoje);
  const id = `ins-${tipo}-${dados.periodo.inicio}`;
  const titulo = tituloDe(dados);

  if (opcoes.simular) return { status: 'simulado', id, titulo, dados };

  if (!opcoes.refazer) {
    const { data: existe, error } = await supabaseAdmin.from('insights_ia').select('id').eq('id', id).maybeSingle();
    if (error) throw new Error(`insights_ia: ${error.message}`);
    if (existe) return { status: 'ja_existe', id };
  }

  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY não configurada');

  const { insights, analise } = await chamarClaude(dados);
  const { error } = await supabaseAdmin.from('insights_ia').upsert({
    id,
    criado_em: new Date().toISOString(),
    tipo,
    periodo_inicio: dados.periodo.inicio,
    periodo_fim: dados.periodo.fim,
    titulo,
    insights,
    analise,
    dados,
    modelo: MODELO,
  });
  if (error) throw new Error(`Falha ao gravar a análise: ${error.message}`);
  return { status: 'gerado', id, titulo, insights: insights.length };
}
