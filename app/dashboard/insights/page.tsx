import Link from 'next/link';
import Header from '@/components/layout/Header';
import { createClient } from '@/lib/supabase/server';
import type { AnaliseSalva, LinhaDRE } from '@/lib/insights-service';
import { proximaAnalise, formatarDataBR } from '@/lib/insights-datas';
import { formatCurrency, formatPercent } from '@/lib/utils';
import { AlertTriangle, Info, CheckCircle, Sparkles, Activity, CalendarClock, History } from 'lucide-react';
import type { TipoInsight, Insight } from '@/types';

export const dynamic = 'force-dynamic';

const iconMap: Record<TipoInsight, { Icon: React.ElementType; bg: string; text: string; border: string; badge: string }> = {
  alerta:   { Icon: AlertTriangle, bg: 'bg-red-50',     text: 'text-red-600',     border: 'border-red-200',     badge: 'bg-red-100 text-red-700' },
  atencao:  { Icon: Info,          bg: 'bg-amber-50',   text: 'text-amber-600',   border: 'border-amber-200',   badge: 'bg-amber-100 text-amber-700' },
  positivo: { Icon: CheckCircle,   bg: 'bg-emerald-50', text: 'text-emerald-600', border: 'border-emerald-200', badge: 'bg-emerald-100 text-emerald-700' },
};

const labelMap: Record<TipoInsight, string> = { alerta: 'Alerta', atencao: 'Atenção', positivo: 'Positivo' };

function SaudeFinanceira({ analise }: { analise: AnaliseSalva }) {
  const d = analise.dados;
  if (!d) return null;
  const c: LinhaDRE = d.dre.consolidado;
  const lim = d.metas.limites_pct;

  const barras = [
    { label: 'Compra de insumos (CMV)', valor: c.cmv_pct,     meta: lim.compraInsumos ?? 40,  menorMelhor: true },
    { label: 'Pessoal (folha + pró-labore)', valor: c.pessoal_pct, meta: lim.folhaPagamento ?? 28, menorMelhor: true },
    { label: 'Margem de lucro',         valor: c.margem_pct,  meta: 10,                         menorMelhor: false },
  ];

  const numeros = [
    { label: 'Faturamento', valor: c.faturamento, meta: d.metas.faturamento_periodo },
    { label: 'Despesas',    valor: c.despesas_total, meta: null },
    { label: 'Lucro',       valor: c.lucro, meta: d.metas.lucro_periodo },
  ];

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5">
      <div className="flex items-center gap-2 mb-1">
        <Activity size={16} className="text-amber-600" />
        <h2 className="text-sm font-semibold text-gray-900">Saúde Financeira</h2>
      </div>
      <p className="text-[0.6875rem] text-gray-400 mb-4">{d.periodo.rotulo} · todas as unidades</p>

      <div className="grid grid-cols-3 gap-2 mb-5">
        {numeros.map(n => (
          <div key={n.label} className="bg-gray-50 rounded-lg p-2">
            <p className="text-[0.625rem] text-gray-500">{n.label}</p>
            <p className={`text-xs font-bold ${n.label === 'Lucro' && n.valor < 0 ? 'text-red-600' : 'text-gray-900'}`}>
              {formatCurrency(n.valor)}
            </p>
            {n.meta != null && <p className="text-[0.625rem] text-gray-400">meta {formatCurrency(n.meta)}</p>}
          </div>
        ))}
      </div>

      {d.projecao_mes && (
        <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-0.5">
          <p className="font-semibold">Projeção para o mês inteiro</p>
          <p>Faturamento: <strong>{formatCurrency(d.projecao_mes.faturamento_projetado)}</strong>
            {d.metas.faturamento_mensal != null && <> (meta {formatCurrency(d.metas.faturamento_mensal)})</>}</p>
          <p>Ainda vai vencer: <strong>{formatCurrency(d.projecao_mes.a_vencer_ate_fim_do_mes.total)}</strong> em {d.projecao_mes.a_vencer_ate_fim_do_mes.quantidade} boleto(s)</p>
        </div>
      )}

      <div className="space-y-4">
        {barras.map(item => {
          if (item.valor == null) {
            return (
              <div key={item.label} className="text-xs text-gray-400">
                <span className="font-medium text-gray-700">{item.label}</span> — sem faturamento no período
              </div>
            );
          }
          const ok = item.menorMelhor ? item.valor <= item.meta : item.valor >= item.meta;
          const largura = Math.max(0, Math.min((item.valor / (item.meta * 1.5)) * 100, 100));
          return (
            <div key={item.label}>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-medium text-gray-700">{item.label}</span>
                <span className={`font-semibold ${ok ? 'text-emerald-600' : 'text-red-600'}`}>
                  {formatPercent(item.valor)} {ok ? '✓' : '⚠'}
                </span>
              </div>
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                <div className={`h-full rounded-full ${ok ? 'bg-emerald-500' : 'bg-red-500'}`} style={{ width: `${largura}%` }} />
              </div>
              <p className="text-xs text-gray-400 mt-0.5">
                Meta: {item.menorMelhor ? 'até' : 'acima de'} {formatPercent(item.meta)} do faturamento
              </p>
            </div>
          );
        })}
      </div>

      {d.avisos_de_dados.length > 0 && (
        <div className="mt-5 pt-3 border-t border-gray-100">
          <p className="text-[0.6875rem] font-semibold text-gray-500 mb-1">Dados incompletos neste período</p>
          <ul className="text-[0.6875rem] text-gray-500 list-disc pl-4 space-y-0.5">
            {d.avisos_de_dados.map((a, i) => <li key={i}>{a}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

function InsightCard({ item }: { item: Insight }) {
  const { Icon, bg, text, border, badge } = iconMap[item.tipo] ?? iconMap.atencao;
  return (
    <div className={`flex gap-4 p-4 rounded-xl border ${bg} ${border}`}>
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${bg}`}>
        <Icon size={18} className={text} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2 mb-1">
          <p className="text-sm font-semibold text-gray-900">{item.titulo}</p>
          <span className={`text-[0.625rem] font-semibold px-2 py-0.5 rounded-full flex-shrink-0 ${badge}`}>
            {labelMap[item.tipo] ?? item.tipo}
          </span>
        </div>
        <p className="text-xs text-gray-600 leading-relaxed">{item.descricao}</p>
        {item.valor && <p className={`text-xs font-bold mt-2 ${text}`}>{item.valor}</p>}
      </div>
    </div>
  );
}

function Aviso({ titulo, texto }: { titulo: string; texto: string }) {
  return (
    <div className="max-w-xl mx-auto mt-10 bg-white rounded-xl border border-gray-200 p-6 text-center">
      <CalendarClock size={28} className="mx-auto text-amber-600 mb-3" />
      <p className="text-sm font-semibold text-gray-900 mb-1">{titulo}</p>
      <p className="text-xs text-gray-500 leading-relaxed">{texto}</p>
    </div>
  );
}

type ItemHistorico = Pick<AnaliseSalva, 'id' | 'tipo' | 'titulo' | 'criado_em' | 'periodo_fim'>;

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  const supabase = await createClient();

  const { data: lista, error } = await supabase
    .from('insights_ia')
    .select('id,tipo,titulo,criado_em,periodo_fim')
    .order('criado_em', { ascending: false })
    .limit(24);

  const cabecalho = <Header title="Insights Financeiros" />;
  const explicacao = `A análise é feita automaticamente 2 vezes por mês: no dia 1 (fechamento do mês anterior) e no dia 15 (como está indo o mês). Próxima: ${proximaAnalise()}.`;

  if (error) {
    return (
      <>
        {cabecalho}
        <main className="flex-1 overflow-y-auto p-6">
          <Aviso titulo="Falta preparar o banco de dados"
            texto="Rode o arquivo supabase/patch_notas_boletos.sql no SQL Editor do Supabase para criar a tabela das análises." />
        </main>
      </>
    );
  }

  const historico = (lista ?? []) as ItemHistorico[];
  const escolhidoId = historico.find(h => h.id === id)?.id ?? historico[0]?.id;

  if (!escolhidoId) {
    return (
      <>
        {cabecalho}
        <main className="flex-1 overflow-y-auto p-6">
          <Aviso titulo={`A primeira análise sai em ${proximaAnalise()}`} texto={explicacao} />
        </main>
      </>
    );
  }

  const { data: linha } = await supabase.from('insights_ia').select('*').eq('id', escolhidoId).maybeSingle();
  const analise = linha as AnaliseSalva | null;
  if (!analise) {
    return (
      <>
        {cabecalho}
        <main className="flex-1 overflow-y-auto p-6">
          <Aviso titulo="Análise não encontrada" texto={explicacao} />
        </main>
      </>
    );
  }

  const insights = Array.isArray(analise.insights) ? analise.insights : [];
  const alertas   = insights.filter(i => i.tipo === 'alerta').length;
  const atencoes  = insights.filter(i => i.tipo === 'atencao').length;
  const positivos = insights.filter(i => i.tipo === 'positivo').length;
  const paragrafos = (analise.analise ?? '').trim().split('\n\n').filter(Boolean);

  const geradoEm = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date(analise.criado_em));

  return (
    <>
      {cabecalho}
      <main className="flex-1 overflow-y-auto p-6 space-y-6">

        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">
              {analise.tipo === 'mensal' ? 'Fechamento do mês' : 'Parcial do mês (1ª quinzena)'}
            </p>
            <h2 className="text-lg font-semibold text-gray-900">{analise.titulo}</h2>
            <p className="text-[0.6875rem] text-gray-400">Gerado em {geradoEm} · próxima análise: {proximaAnalise()}</p>
          </div>
        </div>

        {/* Contadores */}
        <div className="grid grid-cols-3 gap-4">
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-red-600">{alertas}</p>
            <p className="text-xs font-medium text-red-600 mt-1">Alertas</p>
          </div>
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-amber-600">{atencoes}</p>
            <p className="text-xs font-medium text-amber-600 mt-1">Atenção</p>
          </div>
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-emerald-600">{positivos}</p>
            <p className="text-xs font-medium text-emerald-600 mt-1">Positivos</p>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 space-y-3">
            <h2 className="text-sm font-semibold text-gray-900">Alertas e pontos de atenção</h2>
            {insights.map(item => <InsightCard key={item.id} item={item} />)}

            <div className="bg-white rounded-xl border border-gray-200 p-5 mt-6">
              <div className="flex items-center gap-2 mb-4">
                <Sparkles size={16} className="text-amber-600" />
                <h2 className="text-sm font-semibold text-gray-900">Análise</h2>
                <span className="text-[0.625rem] bg-amber-100 text-amber-700 font-semibold px-2 py-0.5 rounded-full">IA</span>
              </div>
              <div className="space-y-3 text-xs text-gray-700 leading-relaxed">
                {paragrafos.map((p, i) => (
                  <p key={i}>
                    {p.split(/\*\*([^*]+)\*\*/g).map((t, j) => (j % 2 ? <strong key={j}>{t}</strong> : t))}
                  </p>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <SaudeFinanceira analise={analise} />

            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-center gap-2 mb-3">
                <History size={16} className="text-amber-600" />
                <h2 className="text-sm font-semibold text-gray-900">Análises anteriores</h2>
              </div>
              <ul className="space-y-1">
                {historico.map(h => (
                  <li key={h.id}>
                    <Link
                      href={`/dashboard/insights?id=${encodeURIComponent(h.id)}`}
                      className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs ${
                        h.id === escolhidoId ? 'bg-amber-50 text-amber-900 font-semibold' : 'text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <span className="truncate">{h.titulo}</span>
                      <span className="text-[0.625rem] text-gray-400 flex-shrink-0">até {formatarDataBR(h.periodo_fim)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-[0.625rem] text-gray-400 mt-3 leading-relaxed">{explicacao}</p>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
