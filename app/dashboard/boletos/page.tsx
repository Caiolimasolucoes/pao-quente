'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle, CalendarClock, CalendarDays, Camera, CheckCircle2, ChevronRight, Clock, Download,
  FilePlus2, ListChecks, MessageCircle, Plus, Search, Trash2, X,
} from 'lucide-react';
import Header from '@/components/layout/Header';
import Modal from '@/components/ui/Modal';
import StatusBadge from '@/components/ui/StatusBadge';
import AvisoWhatsApp from '@/components/boletos/AvisoWhatsApp';
import DetalheBoleto from '@/components/boletos/DetalheBoleto';
import FormBoleto from '@/components/boletos/FormBoleto';
import FormPagamento from '@/components/boletos/FormPagamento';
import { useUnit } from '@/contexts/UnitContext';
import { useDateRange } from '@/contexts/DateRangeContext';
import { useNotificacoes } from '@/contexts/NotificacoesContext';
import { usePermissoes } from '@/contexts/PermissoesContext';
import {
  DIAS_LANCADOS, DIAS_SEMANA, dataLancamento, diaSemana, procurar, separar, situacao, somar, textoAviso, textoPrazo,
  type Boleto, type Visao,
} from '@/lib/boletos';
import { createClient } from '@/lib/supabase/client';
import { buscarTudo } from '@/lib/supabase/buscar-tudo';
import { exportToXlsx } from '@/lib/exportXlsx';
import { formatCurrency, formatDate, hojeISO, somarDias } from '@/lib/utils';

const CATEGORIAS_BOLETO_FALLBACK = [
  { nome: 'Insumos',        subs: ['Mercearia','Laticínios','Carnes','Bebidas','Confeitaria','Embalagens'] },
  { nome: 'Pessoal',        subs: ['Folha de Pagamento','Pró Labore','Retira Sócio'] },
  { nome: 'Encargos',       subs: ['Simples Nacional','FGTS','INSS'] },
  { nome: 'Infraestrutura', subs: ['Aluguel','Energia','Água','Internet','Manutenção'] },
  { nome: 'Outros',         subs: ['Despesas ADM','Investimento','Outros'] },
];

const CORES_UNIDADE = [
  'bg-amber-50 text-amber-700 ring-1 ring-amber-600/20',
  'bg-blue-50 text-blue-700 ring-1 ring-blue-600/20',
  'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20',
  'bg-purple-50 text-purple-700 ring-1 ring-purple-600/20',
  'bg-red-50 text-red-700 ring-1 ring-red-600/20',
];

const VISOES: Visao[] = ['vencidos', 'hoje', 'semana', 'avencer', 'lancados', 'pagos', 'todos'];
const POR_PAGINA = 40;

type Janela = { tipo: 'novo' } | { tipo: 'exportar' } | { tipo: 'aviso' }
  | { tipo: 'editar' | 'excluir'; boleto: Boleto } | { tipo: 'pagar'; boletos: Boleto[] };

/** Muda o endereço sem recarregar: assim o botão "voltar" do celular fecha o boleto aberto. */
function irPara(params: { ver?: string | null; boleto?: string | null }, empilhar: boolean) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v); else url.searchParams.delete(k);
  }
  if (empilhar) window.history.pushState({ boletoAberto: true }, '', url);
  else window.history.replaceState({ boletoAberto: params.boleto !== null && !!window.history.state?.boletoAberto }, '', url);
}

export default function BoletosPage() {
  return (
    <Suspense fallback={<Header title="Gestão de Boletos" />}>
      <GestaoBoletos />
    </Suspense>
  );
}

function GestaoBoletos() {
  const params = useSearchParams();
  const { filtroUnidade, unidades }  = useUnit();
  const { periodo, periodoLabel, noPeriodo } = useDateRange();
  const { recarregar: recarregarSininho } = useNotificacoes();
  const { abasVisiveis, unidadeRestrita } = usePermissoes();

  const listaRef = useRef<HTMLElement>(null);
  const [boletos, setBoletos]           = useState<Boleto[]>([]);
  const [fornecedoresDB, setFornecedoresDB] = useState<{ id: string; nome: string; categoria: string }[]>([]);
  const [fornExtras, setFornExtras]     = useState<{ nome: string; categoria: string }[]>([]);
  const [categoriasDB, setCategoriasDB] = useState<{ nome: string; subs: string[] }[]>([]);
  const [carregando, setCarregando]     = useState(true);
  const [erroCarga, setErroCarga]       = useState('');
  const [hoje, setHoje]                 = useState(() => hojeISO());

  const [busca, setBusca]               = useState('');
  const [limite, setLimite]             = useState(POR_PAGINA);
  const [selecao, setSelecao]           = useState<Set<string> | null>(null); // null = não está selecionando
  const [janela, setJanela]             = useState<Janela | null>(null);
  const [excluindo, setExcluindo]       = useState(false);
  const [erroExcluir, setErroExcluir]   = useState('');
  const [expUnit, setExpUnit]           = useState('todas');

  const carregar = useCallback(async () => {
    const supabase = createClient();
    const [bol, { data: forn }, { data: cats }] = await Promise.all([
      buscarTudo<Boleto>((de, ate) => supabase.from('boletos').select('*').order('vencimento').order('id').range(de, ate)),
      supabase.from('fornecedores').select('*').order('nome'),
      supabase.from('categorias_boleto').select('nome, subcategorias').order('nome'),
    ]);
    setErroCarga(bol.error?.message ?? '');
    if (!bol.error) setBoletos(bol.data);
    setFornecedoresDB(forn ?? []);
    setCategoriasDB((cats ?? []).map(c => ({ nome: c.nome as string, subs: (c.subcategorias as string[]) ?? [] })));
    setHoje(hojeISO());
    setCarregando(false);
  }, []);

  useEffect(() => { carregar(); }, [carregar]);

  // Celular fica dias com a tela aberta: ao voltar, atualiza os boletos e o "hoje"
  useEffect(() => {
    const aoVoltar = () => { if (document.visibilityState === 'visible') carregar(); };
    document.addEventListener('visibilitychange', aoVoltar);
    return () => document.removeEventListener('visibilitychange', aoVoltar);
  }, [carregar]);

  const daUnidade = useMemo(
    () => (filtroUnidade === 'todas' ? boletos : boletos.filter(b => b.unidade_id === filtroUnidade)),
    [boletos, filtroUnidade],
  );
  const listas = useMemo(() => separar(daUnidade, hoje, noPeriodo), [daUnidade, hoje, noPeriodo]);

  const pedida = params.get('ver') as Visao | null;
  const visao: Visao = pedida && VISOES.includes(pedida) ? pedida
    : listas.vencidos.length > 0 ? 'vencidos' : 'semana';
  const buscando = busca.trim() !== '';
  const lista = useMemo(() => (buscando ? procurar(daUnidade, busca) : listas[visao]), [buscando, busca, daUnidade, listas, visao]);
  const visiveis = lista.slice(0, limite);

  const aberto = boletos.find(b => b.id === params.get('boleto') && (!unidadeRestrita || b.unidade_id === unidadeRestrita)) ?? null;
  const parcelas = aberto?.nota_id ? boletos.filter(b => b.nota_id === aberto.nota_id) : [];

  const abertosNaLista = lista.filter(b => b.status !== 'pago');
  const selecionados = selecao ? abertosNaLista.filter(b => selecao.has(b.id)) : [];

  const nomeUnidade = (id: string) => unidades.find(u => u.id === id)?.nome ?? id;
  const corUnidade = (id: string) => CORES_UNIDADE[Math.max(0, unidades.findIndex(u => u.id === id)) % CORES_UNIDADE.length];
  const podeLancarFoto = abasVisiveis.includes('/dashboard/lancamento-fotos');

  // No celular a lista fica abaixo dos cartões: leva a pessoa até ela
  function descerAteLista() {
    if (window.innerWidth < 1024) requestAnimationFrame(() => listaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function escolherVisao(v: Visao) {
    irPara({ ver: v }, false);
    setBusca(''); setLimite(POR_PAGINA); setSelecao(null);
    descerAteLista();
  }
  // Mexeu no calendário: mostra os boletos daquele período (as outras listas não dependem dele)
  const periodoVisto = useRef(periodo);
  useEffect(() => {
    if (periodoVisto.current === periodo) return;
    periodoVisto.current = periodo;
    setBusca(''); setLimite(POR_PAGINA); setSelecao(null);
    if (visao !== 'pagos') irPara({ ver: 'todos' }, false);
    descerAteLista();
  }, [periodo, visao]);

  function abrir(id: string) { irPara({ boleto: id }, !aberto); }
  function fecharDetalhe() {
    if (window.history.state?.boletoAberto) window.history.back();
    else irPara({ boleto: null }, false);
  }
  function alternarSelecao(id: string) {
    setSelecao(prev => {
      const nova = new Set(prev);
      if (nova.has(id)) nova.delete(id); else nova.add(id);
      return nova;
    });
  }
  async function depoisDeSalvar() {
    // Mantém na lista em que a pessoa estava, mesmo que ela tenha esvaziado
    if (!pedida) irPara({ ver: visao }, false);
    await Promise.all([carregar(), recarregarSininho()]);
    setSelecao(null);
    setJanela(null);
  }

  async function excluir(b: Boleto) {
    setExcluindo(true); setErroExcluir('');
    const { data, error } = await createClient().from('boletos').delete().eq('id', b.id).select('id');
    setExcluindo(false);
    if (error || !data?.length) {
      setErroExcluir('Não consegui excluir: ' + (error?.message ?? 'seu usuário não tem permissão.'));
      return;
    }
    if (aberto) fecharDetalhe();
    await depoisDeSalvar();
  }

  async function adicionarFornecedor(nome: string, cat: string) {
    setFornExtras(prev => [...prev, { nome, categoria: cat }]);
    const { error } = await createClient().from('fornecedores').insert({ id: `forn-${Date.now()}`, nome, categoria: cat, ativo: true });
    if (error) {
      alert('Erro ao salvar fornecedor: ' + error.message);
      setFornExtras(prev => prev.filter(f => f.nome !== nome));
    }
  }

  function exportar() {
    const linhas = boletos
      .filter(b => (expUnit === 'todas' || b.unidade_id === expUnit) && noPeriodo(b.vencimento))
      .map(b => {
        const juros = b.valor_pago != null ? Number(b.valor_pago) - Number(b.valor) : 0;
        return {
          'Fornecedor':         b.fornecedor ?? '',
          'Categoria':          b.categoria ?? '',
          'Sub Categoria':      b.sub_categoria ?? '',
          'Unidade':            nomeUnidade(b.unidade_id),
          'Nota Fiscal':        b.numero_nota ?? '',
          'Lançamento':         dataLancamento(b) ?? '',
          'Vencimento':         b.vencimento ?? '',
          'Valor (R$)':         Number(b.valor) || 0,
          'Status':             situacao(b, hoje),
          'Data do Pagamento':  b.data_pagamento ?? '',
          'Valor Pago (R$)':    b.valor_pago != null ? Number(b.valor_pago) : '',
          'Juros/Multa (R$)':   juros > 0 ? juros : '',
        };
      });
    const quem = expUnit === 'todas' ? 'Todas' : nomeUnidade(expUnit);
    exportToXlsx(linhas, `boletos_${quem}_${periodoLabel.replace(/[–/\s]/g, '_')}`);
    setJanela(null);
  }

  const cartoes: { v: Visao; nome: string; dica: string; Icone: typeof Clock; cor: string; ativo: string }[] = [
    { v: 'vencidos', nome: 'Vencidos',         dica: 'passaram do dia',                                   Icone: AlertTriangle, cor: 'text-red-600',     ativo: 'border-red-500 bg-red-50' },
    { v: 'hoje',     nome: 'Vencem hoje',      dica: formatDate(hoje).slice(0, 5),                        Icone: Clock,         cor: 'text-orange-600',  ativo: 'border-orange-500 bg-orange-50' },
    { v: 'semana',   nome: 'Esta semana',      dica: `até ${formatDate(somarDias(hoje, DIAS_SEMANA)).slice(0, 5)}`, Icone: CalendarClock, cor: 'text-amber-700', ativo: 'border-amber-500 bg-amber-50' },
    { v: 'avencer',  nome: 'Todos a vencer',   dica: 'de hoje em diante',                                 Icone: CalendarDays,  cor: 'text-amber-700',   ativo: 'border-amber-500 bg-amber-50' },
    { v: 'lancados', nome: 'Lançados',         dica: `últimos ${DIAS_LANCADOS} dias`,                     Icone: FilePlus2,     cor: 'text-blue-700',    ativo: 'border-blue-500 bg-blue-50' },
    { v: 'pagos',    nome: 'Pagos',            dica: periodoLabel,                                        Icone: CheckCircle2,  cor: 'text-green-700',   ativo: 'border-green-500 bg-green-50' },
  ];
  const titulo = buscando ? 'Resultado da busca'
    : visao === 'todos' ? `Todos de ${periodoLabel}`
    : cartoes.find(c => c.v === visao)!.nome;
  const juros = !buscando && visao === 'pagos'
    ? lista.reduce((s, b) => s + (b.valor_pago != null ? Number(b.valor_pago) - Number(b.valor) : 0), 0) : 0;

  /** Título de grupo da lista: o dia do vencimento (ou do lançamento). */
  function grupo(b: Boleto): string | null {
    if (buscando || visao === 'pagos' || visao === 'todos') return null;
    if (visao === 'lancados') { const d = dataLancamento(b); return d ? `Lançados em ${formatDate(d)}` : null; }
    return b.vencimento ? diaSemana(b.vencimento) : 'Sem vencimento';
  }

  return (
    <>
      <Header title="Gestão de Boletos" />
      <main className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4">

        {/* Lançar e avisar */}
        <div className="grid grid-cols-2 lg:flex gap-2 sm:gap-3">
          {podeLancarFoto && (
            <Link href="/dashboard/lancamento-fotos"
              className="min-h-12 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-xl text-center" style={{ backgroundColor: '#D97706' }}>
              <Camera size={18} className="flex-shrink-0" /> Lançar por foto
            </Link>
          )}
          <button onClick={() => setJanela({ tipo: 'novo' })}
            className={`min-h-12 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl ${podeLancarFoto ? 'text-amber-800 bg-white border-2 border-amber-500' : 'text-white bg-amber-600'}`}>
            <Plus size={18} className="flex-shrink-0" /> Lançar à mão
          </button>
          <button onClick={() => setJanela({ tipo: 'aviso' })} disabled={carregando}
            className="min-h-12 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-green-800 bg-white border border-green-300 rounded-xl disabled:opacity-50">
            <MessageCircle size={18} className="flex-shrink-0" /> Avisar no WhatsApp
          </button>
          <button onClick={() => { setExpUnit(filtroUnidade); setJanela({ tipo: 'exportar' }); }}
            className="min-h-12 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-gray-700 bg-white border border-gray-200 rounded-xl">
            <Download size={18} className="flex-shrink-0" /> Baixar planilha
          </button>
        </div>

        {erroCarga && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700 flex flex-wrap items-center gap-3">
            <span className="flex-1 min-w-48">Não consegui carregar os boletos: {erroCarga}</span>
            <button onClick={() => carregar()} className="min-h-11 px-4 font-semibold border border-red-300 rounded-lg">Tentar de novo</button>
          </div>
        )}

        {/* Resumo: cada cartão abre a sua lista */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(8.75rem,1fr))] md:grid-cols-3 xl:grid-cols-6 gap-2 sm:gap-3">
          {cartoes.map(({ v, nome, dica, Icone, cor, ativo }) => {
            const selecionado = !buscando && visao === v;
            return (
              <button key={v} onClick={() => escolherVisao(v)} aria-pressed={selecionado}
                className={`text-left rounded-xl border-2 p-3 sm:p-4 transition-colors min-w-0 ${selecionado ? ativo : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                <span className={`flex items-center gap-1.5 text-sm font-semibold ${cor}`}>
                  <Icone size={16} className="flex-shrink-0" /> {nome}
                </span>
                <span className="block text-2xl font-bold text-gray-900 tabular-nums mt-1">{carregando ? '…' : listas[v].length}</span>
                <span className="block text-sm font-semibold text-gray-700 tabular-nums break-words">{carregando ? '' : formatCurrency(somar(listas[v]))}</span>
                <span className="block text-xs text-gray-500">{dica}</span>
              </button>
            );
          })}
        </div>

        {/* Lista */}
        <section ref={listaRef} className="bg-white rounded-xl border border-gray-200" aria-label={titulo}>
          <div className="p-3 sm:p-4 border-b border-gray-100 space-y-3">
            <div className="relative">
              <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={busca} onChange={e => { setBusca(e.target.value); setLimite(POR_PAGINA); }}
                placeholder="Buscar fornecedor, valor ou nota" aria-label="Buscar em todos os boletos"
                className="w-full min-h-11 pl-10 pr-11 text-base sm:text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500" />
              {busca && (
                <button onClick={() => setBusca('')} aria-label="Limpar busca" className="absolute right-0 top-0 h-full w-11 flex items-center justify-center text-gray-500">
                  <X size={18} />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="flex-1 min-w-48">
                <h2 className="text-lg font-bold text-gray-900">{titulo}</h2>
                <p className="text-sm text-gray-600">
                  {lista.length} boleto{lista.length !== 1 ? 's' : ''}, {formatCurrency(somar(lista))}
                  {Math.abs(juros) >= 0.01 && ` · ${juros > 0 ? 'juros/multas' : 'descontos'}: ${formatCurrency(Math.abs(juros))}`}
                </p>
                {!buscando && (visao === 'pagos' || visao === 'todos') && (
                  <p className="text-xs text-gray-500">Para ver outros meses ou dias, use o calendário no alto da tela.</p>
                )}
              </div>
              {abertosNaLista.length > 1 && (
                <button onClick={() => setSelecao(selecao ? null : new Set())}
                  className="min-h-11 px-3 flex items-center gap-2 text-sm font-semibold text-green-800 border border-green-300 rounded-xl">
                  {selecao ? <><X size={16} /> Cancelar seleção</> : <><ListChecks size={16} /> Pagar vários</>}
                </button>
              )}
              {!buscando && visao !== 'todos' && (
                <button onClick={() => escolherVisao('todos')} className="min-h-11 text-sm font-semibold text-gray-600 underline">Ver todos</button>
              )}
            </div>
          </div>

          {carregando ? (
            <p className="py-16 text-center text-gray-500 text-sm">Carregando…</p>
          ) : lista.length === 0 ? (
            <p className="px-4 py-12 text-center text-gray-500 text-sm">
              {buscando ? 'Nenhum boleto encontrado com essa busca.'
                : visao === 'vencidos' ? 'Nenhum boleto vencido. Tudo em dia!'
                : visao === 'hoje' ? 'Nenhum boleto vence hoje.'
                : 'Nenhum boleto nesta lista.'}
            </p>
          ) : (
            <ul>
              {visiveis.map((b, i) => {
                const sit = situacao(b, hoje);
                const lancado = dataLancamento(b);
                const g = grupo(b);
                const novoGrupo = g !== null && (i === 0 || grupo(visiveis[i - 1]) !== g);
                const doGrupo = novoGrupo ? lista.filter(x => grupo(x) === g) : [];
                const marcavel = selecao !== null && sit !== 'pago';
                const marcado = marcavel && selecao.has(b.id);
                return (
                  <li key={b.id}>
                    {novoGrupo && (
                      <p className="px-3 sm:px-4 py-2 bg-gray-50 border-y border-gray-100 text-sm font-semibold text-gray-700 flex flex-wrap justify-between gap-x-4">
                        <span>{g}</span>
                        <span className="tabular-nums">{doGrupo.length > 1 && `${doGrupo.length} boletos, `}{formatCurrency(somar(doGrupo))}</span>
                      </p>
                    )}
                    <button
                      onClick={() => (marcavel ? alternarSelecao(b.id) : abrir(b.id))}
                      aria-pressed={marcavel ? marcado : undefined}
                      className={`w-full text-left px-3 sm:px-4 py-3 flex items-center gap-3 border-b border-gray-100 transition-colors ${marcado ? 'bg-green-50' : 'hover:bg-gray-50 active:bg-gray-100'}`}>
                      {marcavel && (
                        <span className={`w-6 h-6 rounded-md border-2 flex-shrink-0 flex items-center justify-center ${marcado ? 'bg-green-600 border-green-600 text-white' : 'border-gray-400'}`}>
                          {marcado && <CheckCircle2 size={16} />}
                        </span>
                      )}
                      <span className="flex-1 min-w-0 flex flex-wrap items-center gap-x-6 gap-y-1">
                        <span className="flex-1 basis-56 min-w-0">
                          <span className="block text-base sm:text-sm font-semibold text-gray-900 break-words">{b.fornecedor || 'Sem fornecedor'}</span>
                          <span className="block text-sm sm:text-xs text-gray-600">
                            {[b.categoria, b.sub_categoria].filter(Boolean).join(' › ')}
                          </span>
                        </span>
                        <span className="basis-44 text-sm sm:text-xs text-gray-600">
                          <span className={`block font-semibold ${sit === 'vencido' ? 'text-red-600' : 'text-gray-800'}`}>
                            {b.vencimento ? `Vencimento ${formatDate(b.vencimento)}` : 'Sem vencimento'}
                          </span>
                          {lancado && <span className="block">Lançado {formatDate(lancado)}</span>}
                        </span>
                        <span className="basis-40 lg:text-right">
                          <span className="block text-lg sm:text-base font-bold text-gray-900 tabular-nums">{formatCurrency(Number(b.valor))}</span>
                          {b.valor_pago != null && Math.abs(Number(b.valor_pago) - Number(b.valor)) >= 0.01 && (
                            <span className="block text-xs text-gray-600">pago {formatCurrency(Number(b.valor_pago))}</span>
                          )}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 lg:w-64">
                          <StatusBadge status={sit} />
                          {sit !== 'pago' && b.vencimento && (
                            <span className={`text-xs font-semibold ${sit === 'vencido' ? 'text-red-600' : 'text-amber-700'}`}>{textoPrazo(b.vencimento, hoje)}</span>
                          )}
                          {filtroUnidade === 'todas' && (
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${corUnidade(b.unidade_id)}`}>{nomeUnidade(b.unidade_id)}</span>
                          )}
                        </span>
                      </span>
                      {!marcavel && <ChevronRight size={20} className="text-gray-400 flex-shrink-0" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {lista.length > limite && (
            <button onClick={() => setLimite(l => l + POR_PAGINA)} className="w-full min-h-12 text-sm font-semibold text-amber-800 hover:bg-amber-50 rounded-b-xl">
              Mostrar mais ({lista.length - limite} restantes)
            </button>
          )}
        </section>
      </main>

      {/* Barra de pagamento em lote */}
      {selecao && (
        <div className="border-t border-gray-200 bg-white p-3 flex flex-wrap gap-2 flex-shrink-0">
          <button onClick={() => setSelecao(new Set(selecionados.length === abertosNaLista.length ? [] : abertosNaLista.map(b => b.id)))}
            className="min-h-12 px-4 text-sm font-semibold text-gray-700 border border-gray-300 rounded-xl">
            {selecionados.length === abertosNaLista.length ? 'Desmarcar todos' : 'Marcar todos'}
          </button>
          <button onClick={() => setJanela({ tipo: 'pagar', boletos: selecionados })} disabled={selecionados.length === 0}
            className="flex-1 min-h-12 px-4 text-sm font-semibold text-white bg-green-600 rounded-xl disabled:opacity-50">
            {selecionados.length === 0 ? 'Toque nos boletos já pagos'
              : `Marcar ${selecionados.length} como pago${selecionados.length > 1 ? 's' : ''} (${formatCurrency(somar(selecionados))})`}
          </button>
        </div>
      )}

      {/* Ficha do boleto */}
      <Modal open={aberto !== null && janela === null} onClose={fecharDetalhe} title="Boleto" size="lg">
        {aberto && (
          <DetalheBoleto key={aberto.id} boleto={aberto} parcelas={parcelas} unidade={nomeUnidade(aberto.unidade_id)} hoje={hoje}
            podeLancarFoto={podeLancarFoto}
            onPagar={() => setJanela({ tipo: 'pagar', boletos: [aberto] })}
            onEditar={() => setJanela({ tipo: 'editar', boleto: aberto })}
            onExcluir={() => { setErroExcluir(''); setJanela({ tipo: 'excluir', boleto: aberto }); }}
            onAbrir={abrir} />
        )}
      </Modal>

      <Modal open={janela?.tipo === 'novo' || janela?.tipo === 'editar'} onClose={() => setJanela(null)} title={janela?.tipo === 'editar' ? 'Editar boleto' : 'Novo boleto'}>
        {(janela?.tipo === 'novo' || janela?.tipo === 'editar') && (
          <FormBoleto
            boleto={janela.tipo === 'editar' ? janela.boleto : null}
            unidadePadrao={filtroUnidade !== 'todas' ? filtroUnidade : unidades[0]?.id ?? ''}
            unidades={unidadeRestrita ? unidades.filter(u => u.id === unidadeRestrita) : unidades}
            categorias={categoriasDB.length ? categoriasDB : CATEGORIAS_BOLETO_FALLBACK}
            fornecedoresDB={fornecedoresDB} fornExtras={fornExtras} onAddFornecedor={adicionarFornecedor}
            onSalvo={depoisDeSalvar} onCancelar={() => setJanela(null)} />
        )}
      </Modal>

      <Modal open={janela?.tipo === 'pagar'} onClose={() => setJanela(null)} title="Registrar pagamento">
        {janela?.tipo === 'pagar' && <FormPagamento boletos={janela.boletos} onPago={depoisDeSalvar} onCancelar={() => setJanela(null)} />}
      </Modal>

      <Modal open={janela?.tipo === 'aviso'} onClose={() => setJanela(null)} title="Avisar no WhatsApp">
        {janela?.tipo === 'aviso' && (
          <AvisoWhatsApp textoInicial={textoAviso(daUnidade, hoje, filtroUnidade === 'todas' && new Set(boletos.filter(b => b.status !== 'pago').map(b => b.unidade_id)).size > 1 ? nomeUnidade : undefined)} />
        )}
      </Modal>

      <Modal open={janela?.tipo === 'exportar'} onClose={() => setJanela(null)} title="Baixar planilha" size="sm">
        <div className="space-y-4">
          <div>
            <label htmlFor="exp-unidade" className="block text-sm font-medium text-gray-700 mb-1.5">Unidade</label>
            <select id="exp-unidade" value={expUnit} onChange={e => setExpUnit(e.target.value)} disabled={!!unidadeRestrita}
              className="w-full min-h-11 px-3 py-2 text-base sm:text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-amber-500">
              <option value="todas">Todas as unidades</option>
              {unidades.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
            </select>
          </div>
          <p className="text-sm text-gray-600">Vencimentos de {periodoLabel}. Para mudar, use o calendário no alto da tela.</p>
          <button onClick={exportar} className="w-full min-h-12 flex items-center justify-center gap-2 text-sm font-semibold text-white rounded-xl" style={{ backgroundColor: '#D97706' }}>
            <Download size={16} /> Baixar
          </button>
        </div>
      </Modal>

      <Modal open={janela?.tipo === 'excluir'} onClose={() => setJanela(null)} title="Excluir boleto" size="sm">
        {janela?.tipo === 'excluir' && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 p-3 bg-red-50 border border-red-200 rounded-xl">
              <AlertTriangle size={20} className="text-red-600 flex-shrink-0 mt-0.5" />
              <p className="text-sm font-semibold text-red-800">O boleto será apagado para sempre. Não dá para desfazer.</p>
            </div>
            <div>
              <p className="text-base font-bold text-gray-900 break-words">{janela.boleto.fornecedor}</p>
              <p className="text-sm text-gray-600">
                {formatCurrency(Number(janela.boleto.valor))}{janela.boleto.vencimento && ` · vencimento ${formatDate(janela.boleto.vencimento)}`}
              </p>
            </div>
            {erroExcluir && <p role="alert" className="text-sm text-red-600">{erroExcluir}</p>}
            <div className="flex gap-3">
              <button onClick={() => setJanela(null)} className="flex-1 min-h-12 text-sm font-medium text-gray-700 border border-gray-300 rounded-xl">Cancelar</button>
              <button onClick={() => excluir(janela.boleto)} disabled={excluindo}
                className="flex-1 min-h-12 flex items-center justify-center gap-2 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl disabled:opacity-60">
                <Trash2 size={16} /> {excluindo ? 'Excluindo…' : 'Excluir'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
