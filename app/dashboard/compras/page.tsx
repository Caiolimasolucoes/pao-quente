'use client';

import { useState, useMemo, useRef, useEffect } from 'react';
import Header from '@/components/layout/Header';
import Modal from '@/components/ui/Modal';
import { formatCurrency, formatDate } from '@/lib/utils';
import { Plus, Search, Building2, X, Package, Truck, ChevronRight, Link2, FileText, Pencil, Download } from 'lucide-react';
import { useUnit } from '@/contexts/UnitContext';
import { useDateRange } from '@/contexts/DateRangeContext';
import { usePermissoes } from '@/contexts/PermissoesContext';
import { createClient } from '@/lib/supabase/client';
import { exportToXlsx } from '@/lib/exportXlsx';

const CORES_BG_BADGE = [
  'bg-amber-50 text-amber-700 ring-1 ring-amber-600/20',
  'bg-blue-50 text-blue-700 ring-1 ring-blue-600/20',
  'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20',
  'bg-purple-50 text-purple-700 ring-1 ring-purple-600/20',
  'bg-red-50 text-red-700 ring-1 ring-red-600/20',
];

const MESES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

const CATEGORIAS_COMPRA_FALLBACK = ['Mercearia','Laticínios','Carnes','Bebidas','Confeitaria','Embalagens','Ovos / Aves','Biscoitos'];
const UNIDADES_MEDIDA   = ['KG','L','UN','DZ','CX','PC','MACO'];

function arred(n: number) {
  return Math.round(n * 100) / 100;
}

// Aceita "2,5", "1.234,56", "12.5" e "R$ 3,90". Vazio → null; inválido → NaN.
function lerNumero(texto: string): number | null {
  const t = texto.replace(/R\$|\s/g, '');
  if (!t) return null;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normal);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

function mostrarNumero(v: number | string | null | undefined, casas: number) {
  if (v == null || v === '') return '';
  return Number(v).toLocaleString('pt-BR', {
    minimumFractionDigits: casas === 2 ? 2 : 0,
    maximumFractionDigits: casas,
  });
}

// O Resumo/DRE soma os boletos, então a diferença do total precisa ir para o boleto da mesma nota.
async function ajustarBoletoVinculado(compra: { unidade_id: string; fornecedor: string; data: string; nota_id?: string | null }, diferenca: number): Promise<{ tipo: 'ok' | 'info' | 'erro'; texto: string } | null> {
  if (Math.abs(diferenca) < 0.005) return null;
  const supabase = createClient();
  let data: { id: string; valor: number; valor_pago: number | null; status: string }[] | null = null;
  if (compra.nota_id) {
    // Boletos da mesma nota (ligados pelo Lançamento por Foto).
    const r = await supabase.from('boletos').select('id, valor, valor_pago, status').eq('nota_id', compra.nota_id);
    data = r.data;
    if (data && data.length > 1) {
      return {
        tipo: 'info',
        texto: `Compra salva. A nota de ${compra.fornecedor} tem ${data.length} boletos (parcelas): ajuste o valor da parcela certa em Gestão de Boletos (o Resumo usa os boletos).`,
      };
    }
  }
  if (!data || data.length === 0) {
    const r = await supabase
      .from('boletos')
      .select('id, valor, valor_pago, status')
      .eq('unidade_id', compra.unidade_id)
      .eq('fornecedor', compra.fornecedor)
      .eq('vencimento', compra.data)
      .eq('vinculado_compra', true);
    data = r.data;
  }

  if (!data || data.length !== 1) {
    return {
      tipo: 'info',
      texto: `Compra salva. Não achei um boleto vinculado a esta nota de ${compra.fornecedor}: se ela tem boleto, ajuste o valor em Gestão de Boletos (o Resumo usa os boletos).`,
    };
  }

  const boleto = data[0];
  const novoValor = arred(Number(boleto.valor) + diferenca);
  const patch: Record<string, number> = { valor: novoValor };
  if (boleto.status === 'pago' && boleto.valor_pago != null && Math.abs(Number(boleto.valor_pago) - Number(boleto.valor)) < 0.005) {
    patch.valor_pago = novoValor;
  }
  const { error } = await supabase.from('boletos').update(patch).eq('id', boleto.id);
  if (error) return { tipo: 'erro', texto: `Compra salva, mas não consegui ajustar o boleto: ${error.message}` };
  return { tipo: 'ok', texto: `Salvo. Boleto de ${compra.fornecedor} ajustado para ${formatCurrency(novoValor)}.` };
}

function CampoNumeroInline({ valor, casas, onSalvar, rotulo, destaque }: {
  valor: number | string | null | undefined;
  casas: number;
  onSalvar: (novo: number | null) => void;
  rotulo: string;
  destaque?: boolean;
}) {
  const original = mostrarNumero(valor, casas);
  return (
    <input
      key={original}
      type="text"
      inputMode="decimal"
      aria-label={rotulo}
      title="Toque para editar"
      defaultValue={original}
      placeholder="—"
      onFocus={e => e.currentTarget.select()}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { e.currentTarget.value = original; e.currentTarget.blur(); }
      }}
      onBlur={e => {
        const novo = lerNumero(e.currentTarget.value);
        if (Number.isNaN(novo)) { e.currentTarget.value = original; return; }
        const atual = valor == null || valor === '' ? null : Number(valor);
        if (novo === atual) return;
        e.currentTarget.value = mostrarNumero(novo, casas);
        onSalvar(novo);
      }}
      className={`w-20 text-right tabular-nums ${destaque ? 'text-red-600 font-semibold border-red-400' : 'text-gray-700 border-gray-300'} bg-transparent border-0 border-b border-dashed hover:border-amber-500 focus:border-solid focus:border-amber-500 focus:bg-amber-50 rounded-sm px-1 py-0.5 focus:outline-none`}
    />
  );
}

type ResultItem =
  | { tipo: 'combo';      prodNome: string; fornNome: string; cat: string; un: string }
  | { tipo: 'fornecedor'; fornNome: string; cat: string };

function ProdutoAutocomplete({
  comprasDB, produtosDB, fornecedoresDB, onSelect, produtosExtras, onAddProduto, categorias,
}: {
  comprasDB: any[]; produtosDB: any[]; fornecedoresDB: any[];
  onSelect: (prod: string, forn: string, un: string) => void;
  produtosExtras: { nome: string; unidade: string; cat: string }[];
  onAddProduto: (nome: string, unidade: string, cat: string) => void;
  categorias: string[];
}) {
  const [query, setQuery]             = useState('');
  const [aberto, setAberto]           = useState(false);
  const [selecionado, setSelecionado] = useState<{ prod: string; forn: string } | null>(null);
  const [novoMode, setNovoMode]       = useState(false);
  const [novoProdNome, setNovoProdNome]   = useState('');
  const [novaUnMedida, setNovaUnMedida]   = useState('KG');
  const [novaCategoria, setNovaCategoria] = useState('Mercearia');
  const inputRef     = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setAberto(false);
    }
    document.addEventListener('click', handle);
    return () => document.removeEventListener('click', handle);
  }, []);

  const resultados: ResultItem[] = useMemo(() => {
    if (!query.trim()) return [];
    const q = query.toLowerCase();
    const results: ResultItem[] = [];
    const seen = new Set<string>();
    for (const c of comprasDB) {
      const key = `${c.produto}||${c.fornecedor}`;
      if (!seen.has(key) && (c.produto.toLowerCase().includes(q) || c.fornecedor.toLowerCase().includes(q))) {
        seen.add(key);
        results.push({ tipo: 'combo', prodNome: c.produto, fornNome: c.fornecedor, cat: c.categoria, un: c.unidade });
      }
    }
    const todosProdutos = [
      ...produtosDB,
      ...produtosExtras.map((p, i) => ({ id: `extra-${i}`, nome: p.nome, unidade: p.unidade, categoria: p.cat })),
    ];
    for (const p of todosProdutos) {
      if (p.nome.toLowerCase().includes(q) && !results.some(r => r.tipo === 'combo' && r.prodNome === p.nome))
        results.push({ tipo: 'combo', prodNome: p.nome, fornNome: '', cat: p.categoria, un: p.unidade });
    }
    for (const f of fornecedoresDB) {
      if (f.nome.toLowerCase().includes(q) && !results.some(r => r.tipo === 'combo' && r.fornNome === f.nome))
        results.push({ tipo: 'fornecedor', fornNome: f.nome, cat: f.categoria });
    }
    return results.slice(0, 10);
  }, [query, comprasDB, produtosDB, fornecedoresDB, produtosExtras]);

  function handleSelect(r: ResultItem) {
    const prod = r.tipo === 'combo' ? r.prodNome : query;
    const forn = r.tipo === 'combo' ? r.fornNome : r.fornNome;
    const un   = r.tipo === 'combo' ? r.un : '';
    setSelecionado({ prod, forn });
    setAberto(false);
    setQuery('');
    onSelect(prod, forn, un);
  }

  function handleClear() {
    setSelecionado(null);
    setQuery('');
    onSelect('', '', '');
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  function handleAddProduto() {
    if (!novoProdNome.trim()) return;
    onAddProduto(novoProdNome.trim(), novaUnMedida, novaCategoria);
    setSelecionado({ prod: novoProdNome.trim(), forn: '' });
    onSelect(novoProdNome.trim(), '', novaUnMedida);
    setNovoMode(false);
    setAberto(false);
    setQuery('');
    setNovoProdNome('');
  }

  if (selecionado) {
    return (
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-2 bg-amber-50 text-amber-800 border border-amber-200 rounded-lg px-3 py-2 text-sm font-medium">
          <Package size={14} />
          {selecionado.prod}
          {selecionado.forn && (
            <span className="text-xs text-amber-600 font-normal flex items-center gap-1">
              <ChevronRight size={10} />{selecionado.forn}
            </span>
          )}
          <button onClick={handleClear} className="ml-1 text-amber-400 hover:text-amber-700"><X size={12} /></button>
        </span>
        <span className="text-xs text-gray-400">Clique no × para trocar</span>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input ref={inputRef} type="text" placeholder="Digite o produto ou fornecedor…"
          value={query}
          onChange={e => { setQuery(e.target.value); setAberto(true); setNovoMode(false); }}
          onFocus={() => query && setAberto(true)}
          className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500"
        />
      </div>
      {aberto && query.trim() && (
        <div className="absolute z-50 w-full mt-1 bg-white rounded-xl border border-gray-200 shadow-lg overflow-hidden">
          {resultados.length > 0 ? (
            <>
              <ul className="py-1 max-h-52 overflow-y-auto">
                {resultados.map((r, i) => (
                  <li key={i}>
                    <button onClick={e => { e.stopPropagation(); handleSelect(r); }}
                      className="w-full flex items-start gap-3 px-4 py-2.5 hover:bg-amber-50 text-left transition-colors">
                      {r.tipo === 'combo' ? <Package size={14} className="text-amber-600 mt-0.5 flex-shrink-0" /> : <Truck size={14} className="text-blue-500 mt-0.5 flex-shrink-0" />}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">{r.tipo === 'combo' ? r.prodNome : r.fornNome}</p>
                        <p className="text-xs text-gray-400">{r.tipo === 'combo' ? (r.fornNome ? `Fornecedor: ${r.fornNome}` : `Categoria: ${r.cat}`) : `Fornecedor · ${r.cat}`}</p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="border-t border-gray-100 px-4 py-2">
                <button onClick={e => { e.stopPropagation(); setNovoMode(true); setAberto(false); setNovoProdNome(query); }}
                  className="text-xs text-amber-700 font-medium flex items-center gap-1 hover:text-amber-900">
                  <Plus size={12} /> Cadastrar novo produto/insumo
                </button>
              </div>
            </>
          ) : (
            <div className="p-4">
              <p className="text-sm text-gray-500 mb-3">Nenhum resultado para <strong>"{query}"</strong></p>
              <button onClick={e => { e.stopPropagation(); setNovoMode(true); setAberto(false); setNovoProdNome(query); }}
                className="flex items-center gap-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 px-4 py-2 rounded-lg transition-colors">
                <Plus size={14} /> Cadastrar novo produto/insumo
              </button>
            </div>
          )}
        </div>
      )}
      {novoMode && (
        <div className="mt-2 p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-amber-900 flex items-center gap-2"><Package size={14} /> Cadastrar novo produto / insumo</p>
            <button onClick={() => setNovoMode(false)} className="text-amber-400 hover:text-amber-700"><X size={14} /></button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-3 sm:col-span-1">
              <label className="block text-xs font-medium text-gray-700 mb-1">Nome do produto *</label>
              <input type="text" placeholder="Ex: Farinha de Trigo" value={novoProdNome}
                onChange={e => setNovoProdNome(e.target.value)} autoFocus
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Unidade</label>
              <select value={novaUnMedida} onChange={e => setNovaUnMedida(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                {UNIDADES_MEDIDA.map(u => <option key={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Categoria</label>
              <select value={novaCategoria} onChange={e => setNovaCategoria(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                {categorias.map((c: string) => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button onClick={handleAddProduto} disabled={!novoProdNome.trim()}
              className="px-4 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-50" style={{ backgroundColor: '#D97706' }}>
              Cadastrar e selecionar
            </button>
            <button onClick={() => setNovoMode(false)} className="px-3 py-2 text-sm text-gray-600 hover:text-gray-900">Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ComprasPage() {
  const [listaCompras, setListaCompras]   = useState<any[]>([]);
  const [produtosDB, setProdutosDB]       = useState<any[]>([]);
  const [fornecedoresDB, setFornecedoresDB] = useState<any[]>([]);
  const [categoriasDB, setCategoriasDB]   = useState<string[]>([]);
  const [carregando, setCarregando]       = useState(true);
  const [salvando, setSalvando]           = useState(false);
  const [erro, setErro]                   = useState('');
  const [modalOpen, setModalOpen]         = useState(false);
  const [busca, setBusca]                 = useState('');
  const [produtosExtras, setProdutosExtras] = useState<{ nome: string; unidade: string; cat: string }[]>([]);
  const [formUnidade, setFormUnidade]     = useState('1');
  const [formData, setFormData]           = useState(new Date().toISOString().split('T')[0]);
  const [formCategoria, setFormCategoria] = useState('Mercearia');
  const [formProd, setFormProd]           = useState('');
  const [formForn, setFormForn]           = useState('');
  const [formUnMedida, setFormUnMedida]   = useState('KG');
  const [formQtd, setFormQtd]             = useState('');
  const [formVlrUnit, setFormVlrUnit]     = useState('');
  const [valorTotal, setValorTotal]       = useState('');
  const [gerarBoleto, setGerarBoleto]     = useState(false);
  const [vencimentoBoleto, setVencimentoBoleto] = useState('');
  const [editandoCompra, setEditandoCompra] = useState<any>(null);
  const [salvandoEdit, setSalvandoEdit]     = useState(false);
  const [erroEdit, setErroEdit]             = useState('');
  const [expOpen, setExpOpen]               = useState(false);
  const [expUnit, setExpUnit]               = useState('todas');
  const [salvandoId, setSalvandoId]         = useState<string | null>(null);
  const [aviso, setAviso]                   = useState<{ tipo: 'ok' | 'info' | 'erro'; texto: string } | null>(null);
  const listaRef                            = useRef<typeof listaCompras>([]);
  const filaRef                             = useRef<Promise<void>>(Promise.resolve());
  const avisoTimerRef                       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { filtroUnidade, unidades }       = useUnit();
  const { mesInicio, mesFim, ano }        = useDateRange();
  const { verHistoricoFaturamento }       = usePermissoes();

  const periodoLabel = mesInicio === mesFim
    ? `${MESES[mesInicio]} ${ano}`
    : `${MESES[mesInicio]}–${MESES[mesFim]} ${ano}`;

  const inRange = (dataStr: string) => {
    const [y, m] = (dataStr as string).split('-').map(Number);
    return y === ano && (m - 1) >= mesInicio && (m - 1) <= mesFim;
  };

  const CATEGORIAS_COMPRA = categoriasDB.length > 0 ? categoriasDB : CATEGORIAS_COMPRA_FALLBACK;

  async function carregarDados() {
    const supabase = createClient();
    const [{ data: comprasData }, { data: prodData }, { data: fornData }, { data: catData }] = await Promise.all([
      supabase.from('compras').select('*').order('data', { ascending: false }),
      supabase.from('produtos').select('*').order('nome'),
      supabase.from('fornecedores').select('*').order('nome'),
      supabase.from('categorias_compra').select('nome').order('nome'),
    ]);
    setListaCompras(comprasData || []);
    setProdutosDB(prodData || []);
    setFornecedoresDB(fornData || []);
    setCategoriasDB((catData || []).map((c: any) => c.nome as string).filter(Boolean));
    setCarregando(false);
  }

  useEffect(() => { carregarDados(); }, []);
  useEffect(() => { listaRef.current = listaCompras; }, [listaCompras]);

  function mostrarAviso(novo: { tipo: 'ok' | 'info' | 'erro'; texto: string }) {
    setAviso(novo);
    if (avisoTimerRef.current) clearTimeout(avisoTimerRef.current);
    avisoTimerRef.current = setTimeout(() => setAviso(null), novo.tipo === 'ok' ? 4000 : 10000);
  }

  // Salvamentos em fila: duas edições seguidas na mesma linha usam sempre o valor mais recente.
  function salvarInline(id: string, campo: 'quantidade' | 'valor_unitario', valor: number | null) {
    filaRef.current = filaRef.current.then(async () => {
      const c = listaRef.current.find(x => x.id === id);
      if (!c) return;
      const qtd = campo === 'quantidade' ? valor : (c.quantidade != null ? Number(c.quantidade) : null);
      const unit = campo === 'valor_unitario' ? valor : (c.valor_unitario != null ? Number(c.valor_unitario) : null);
      const totalAntigo = Number(c.valor_total);
      const novoTotal = qtd && unit ? arred(qtd * unit) : totalAntigo;
      const patch: Record<string, number | null> = { quantidade: qtd, valor_unitario: unit, valor_total: novoTotal };
      if (c.ajuste_automatico) patch.ajuste_automatico = null; // corrigido à mão: tira a marca vermelha

      listaRef.current = listaRef.current.map(x => x.id === id ? { ...x, ...patch } : x);
      setListaCompras(listaRef.current);
      setSalvandoId(id);

      const { error } = await createClient().from('compras').update(patch).eq('id', id);
      if (error) {
        listaRef.current = listaRef.current.map(x => x.id === id ? c : x);
        setListaCompras(listaRef.current);
        mostrarAviso({ tipo: 'erro', texto: `Não consegui salvar ${c.produto}: ${error.message}` });
      } else {
        const ajuste = await ajustarBoletoVinculado(c, novoTotal - totalAntigo);
        mostrarAviso(ajuste ?? { tipo: 'ok', texto: `${c.produto} atualizado.` });
      }
      setSalvandoId(null);
    });
  }

  function handleExportCompras() {
    const unidNome = (uid: string) => unidades.find(u => u.id === uid)?.nome ?? uid;
    const rows = listaCompras
      .filter(c => (expUnit === 'todas' || c.unidade_id === expUnit) && c.data && inRange(c.data))
      .sort((a, b) => a.data.localeCompare(b.data))
      .map(c => ({
        'Data':           c.data ?? '',
        'Produto':        c.produto ?? '',
        'Fornecedor':     c.fornecedor ?? '',
        'Categoria':      c.categoria ?? '',
        'Unidade':        unidNome(c.unidade_id),
        'Qtd':            c.quantidade ?? '',
        'Un. Medida':     c.unidade ?? '',
        'Valor Unit. (R$)': Number(c.valor_unitario) || 0,
        'Total (R$)':     Number(c.valor_total) || 0,
      }));
    const label = expUnit === 'todas' ? 'Todas' : (unidades.find(u => u.id === expUnit)?.nome ?? expUnit);
    exportToXlsx(rows, `compras_${label}_${periodoLabel.replace(/[–\s]/g, '_')}`);
    setExpOpen(false);
  }

  const lista = listaCompras.filter(c => {
    const matchUnidade = filtroUnidade === 'todas' || c.unidade_id === filtroUnidade;
    const matchBusca = (c.produto || '').toLowerCase().includes(busca.toLowerCase()) ||
                       (c.fornecedor || '').toLowerCase().includes(busca.toLowerCase());
    const matchData = c.data ? inRange(c.data) : true;
    return matchUnidade && matchBusca && matchData;
  });

  const totalFiltrado = lista.reduce((acc, c) => acc + Number(c.valor_total), 0);

  const totalPorUnidade = useMemo(() =>
    unidades.map((u, i) => ({
      id: u.id,
      nome: u.nome,
      cor: CORES_BG_BADGE[i % CORES_BG_BADGE.length],
      total: listaCompras
        .filter(c => c.unidade_id === u.id && c.data && inRange(c.data))
        .reduce((a, c) => a + Number(c.valor_total), 0),
      count: listaCompras.filter(c => c.unidade_id === u.id && c.data && inRange(c.data)).length,
    })),
  [listaCompras, unidades, mesInicio, mesFim, ano]);

  function handleOpenModal() {
    setFormProd(''); setFormForn(''); setFormUnMedida('KG');
    setFormQtd(''); setFormVlrUnit(''); setValorTotal('');
    setGerarBoleto(false); setVencimentoBoleto('');
    setErro(''); setModalOpen(true);
  }

  // Calcula total automaticamente quando qtd e vlr unit mudam
  useEffect(() => {
    const qtd = parseFloat(formQtd);
    const unit = parseFloat(formVlrUnit);
    if (qtd > 0 && unit > 0) setValorTotal((qtd * unit).toFixed(2));
  }, [formQtd, formVlrUnit]);

  async function handleSalvar() {
    if (!formProd) { setErro('Selecione um produto.'); return; }
    if (!valorTotal || parseFloat(valorTotal) <= 0) { setErro('Informe o valor total.'); return; }
    setSalvando(true);
    setErro('');
    const supabase = createClient();
    const novaCompra = {
      id: `c-${Date.now()}`,
      unidade_id: formUnidade,
      data: formData,
      produto: formProd,
      fornecedor: formForn || '-',
      categoria: formCategoria,
      quantidade: parseFloat(formQtd) || null,
      unidade: formUnMedida,
      valor_unitario: parseFloat(formVlrUnit) || null,
      valor_total: parseFloat(valorTotal),
    };
    const { error } = await supabase.from('compras').insert(novaCompra);
    if (error) { setErro('Erro ao salvar: ' + error.message); setSalvando(false); return; }

    if (gerarBoleto && vencimentoBoleto) {
      await supabase.from('boletos').insert({
        id: `b-${Date.now()}`,
        unidade_id: formUnidade,
        fornecedor: formForn || formProd,
        categoria: 'Compra de Insumos',
        sub_categoria: formCategoria,
        valor: parseFloat(valorTotal),
        vencimento: vencimentoBoleto,
        status: 'pendente',
        vinculado_compra: true,
      });
    }

    await carregarDados();
    setSalvando(false);
    setModalOpen(false);
  }

  function handleOpenEditCompra(compra: any) {
    setEditandoCompra(compra);
    setFormUnidade(compra.unidade_id || '1');
    setFormData(compra.data || new Date().toISOString().split('T')[0]);
    setFormCategoria(compra.categoria || 'Mercearia');
    setFormProd(compra.produto || '');
    setFormForn(compra.fornecedor || '');
    setFormUnMedida(compra.unidade || 'KG');
    setFormQtd(compra.quantidade != null ? String(compra.quantidade) : '');
    setFormVlrUnit(compra.valor_unitario != null ? String(compra.valor_unitario) : '');
    setValorTotal(compra.valor_total != null ? String(compra.valor_total) : '');
    setErroEdit('');
  }

  async function handleSalvarEditCompra() {
    if (!editandoCompra) return;
    if (!formProd.trim()) { setErroEdit('Informe o produto.'); return; }
    if (!valorTotal || parseFloat(valorTotal) <= 0) { setErroEdit('Informe o valor total.'); return; }
    setSalvandoEdit(true);
    setErroEdit('');
    const supabase = createClient();
    const { error } = await supabase.from('compras').update({
      unidade_id: formUnidade,
      data: formData,
      produto: formProd.trim(),
      fornecedor: formForn.trim() || '-',
      categoria: formCategoria,
      quantidade: parseFloat(formQtd) || null,
      unidade: formUnMedida,
      valor_unitario: parseFloat(formVlrUnit) || null,
      valor_total: parseFloat(valorTotal),
      ...(editandoCompra.ajuste_automatico ? { ajuste_automatico: null } : {}),
    }).eq('id', editandoCompra.id);
    if (error) { setErroEdit('Erro ao salvar: ' + error.message); setSalvandoEdit(false); return; }
    const ajuste = await ajustarBoletoVinculado(editandoCompra, parseFloat(valorTotal) - Number(editandoCompra.valor_total));
    if (ajuste) mostrarAviso(ajuste);
    await carregarDados();
    setSalvandoEdit(false);
    setEditandoCompra(null);
  }

  return (
    <>
      <Header title="Gestão de Compras" />
      <main className="flex-1 overflow-y-auto p-6 space-y-5">
        {verHistoricoFaturamento && (
          <div className={`grid grid-cols-1 gap-4 ${totalPorUnidade.length <= 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-4'}`}>
            <div className="bg-white rounded-xl border border-gray-200 p-4">
              <p className="text-xs text-gray-500 mb-1">Total — {periodoLabel}</p>
              <p className="text-[1.625rem] leading-none font-display italic text-gray-900">{formatCurrency(totalPorUnidade.reduce((a, u) => a + u.total, 0))}</p>
              <p className="text-xs text-gray-400 mt-1">{totalPorUnidade.reduce((a, u) => a + u.count, 0)} lançamentos no período</p>
            </div>
            {totalPorUnidade.map(u => (
              <div key={u.id} className="bg-white rounded-xl border border-gray-200 p-4">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${u.cor}`}>{u.nome}</span>
                </div>
                <p className="text-[1.625rem] leading-none font-display italic text-gray-900">{formatCurrency(u.total)}</p>
                <p className="text-xs text-gray-400 mt-1">{u.count} compras no período</p>
              </div>
            ))}
          </div>
        )}

        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="relative min-w-48 max-w-xs">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input type="text" placeholder="Buscar produto ou fornecedor…" value={busca}
                  onChange={e => setBusca(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
              {filtroUnidade !== 'todas' && (
                <span className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg border border-amber-200">
                  <Building2 size={12} /> {unidades.find(u => u.id === filtroUnidade)?.nome ?? filtroUnidade}
                </span>
              )}
            </div>
            <button onClick={() => { setExpUnit(filtroUnidade); setExpOpen(true); }}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-gray-700 rounded-lg border border-gray-200 hover:bg-gray-50">
              <Download size={15} /> Baixar .xlsx
            </button>
            <button onClick={handleOpenModal} className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white rounded-lg" style={{ backgroundColor: '#D97706' }}>
              <Plus size={15} /> Nova Compra
            </button>
          </div>

          {aviso && (
            <div
              role="status"
              className={`mx-5 mt-4 rounded-lg px-3 py-2 text-sm flex items-start justify-between gap-3 ${
                aviso.tipo === 'erro' ? 'bg-red-50 text-red-700 border border-red-200'
                  : aviso.tipo === 'info' ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-green-50 text-green-700 border border-green-200'
              }`}
            >
              <span>{aviso.texto}</span>
              <button onClick={() => setAviso(null)} aria-label="Fechar aviso" className="opacity-60 hover:opacity-100">
                <X size={14} />
              </button>
            </div>
          )}
          {!carregando && lista.length > 0 && (
            <p className="px-5 pt-3 text-xs text-gray-400">
              Toque na quantidade ou no valor unitário para corrigir. O total é recalculado na hora.
            </p>
          )}

          {carregando ? (
            <div className="py-16 text-center text-gray-400 text-sm">Carregando…</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50">
                    {['Data','Produto','Fornecedor','Categoria','Unidade','Qtd / Un','Valor Unit.','Total',''].map(h => (
                      <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {lista.map(c => (
                    <tr key={c.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">{formatDate(c.data)}</td>
                      <td className="px-4 py-3 font-medium text-gray-900">
                        {c.produto}
                        {c.ajuste_automatico && (
                          <span className="block text-[11px] font-semibold text-red-600" title="Corrigido automaticamente na leitura da foto. Edite a quantidade ou o valor para tirar a marca.">
                            ✎ ajustado: {c.ajuste_automatico}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-600">{c.fornecedor}</td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-blue-600/20">{c.categoria}</span>
                      </td>
                      <td className="px-4 py-3">
                        {(() => {
                          const idx = unidades.findIndex(u => u.id === c.unidade_id);
                          return (
                            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${CORES_BG_BADGE[idx >= 0 ? idx % CORES_BG_BADGE.length : 0]}`}>
                              {unidades[idx]?.nome ?? c.unidade_id}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <CampoNumeroInline
                            valor={c.quantidade}
                            casas={3}
                            rotulo={`Quantidade de ${c.produto}`}
                            destaque={!!c.ajuste_automatico && /quantidade/i.test(c.ajuste_automatico)}
                            onSalvar={v => salvarInline(c.id, 'quantidade', v)}
                          />
                          <span className="text-xs text-gray-400">{c.unidade}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-gray-600 text-right whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <span className="text-xs text-gray-400">R$</span>
                          <CampoNumeroInline
                            valor={c.valor_unitario}
                            casas={2}
                            rotulo={`Valor unitário de ${c.produto}`}
                            destaque={!!c.ajuste_automatico && /unit/i.test(c.ajuste_automatico)}
                            onSalvar={v => salvarInline(c.id, 'valor_unitario', v)}
                          />
                        </span>
                      </td>
                      <td className={`px-4 py-3 font-semibold text-right tabular-nums whitespace-nowrap ${salvandoId === c.id ? 'text-amber-600' : 'text-gray-900'}`}>
                        {formatCurrency(c.valor_total)}
                      </td>
                      <td className="px-3 py-3">
                        <button onClick={() => handleOpenEditCompra(c)}
                          className="p-1.5 text-gray-300 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors" title="Editar">
                          <Pencil size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {lista.length === 0 && (
                    <tr><td colSpan={9} className="px-4 py-10 text-center text-gray-400 text-sm">Nenhuma compra encontrada.</td></tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-gray-200 bg-amber-50">
                    <td colSpan={7} className="px-4 py-3 text-sm font-semibold text-gray-900">Total filtrado</td>
                    <td className="px-4 py-3 text-sm font-bold text-amber-800 text-right tabular-nums">{formatCurrency(totalFiltrado)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </main>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Nova Compra" size="lg">
        <div className="space-y-4">
          {/* Unidade */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1.5">Unidade</label>
            <div className="grid grid-cols-2 gap-3">
              {unidades.map(u => (
                <button key={u.id} onClick={() => setFormUnidade(u.id)}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border-2 text-sm font-medium transition-colors ${formUnidade === u.id ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700 hover:border-amber-300'}`}>
                  <Building2 size={14} /> {u.nome}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Data</label>
              <input type="date" value={formData} onChange={e => setFormData(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Categoria</label>
              <select value={formCategoria} onChange={e => setFormCategoria(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                {CATEGORIAS_COMPRA.map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1.5">Produto / Fornecedor</label>
            <ProdutoAutocomplete key={modalOpen ? 'open' : 'closed'}
              comprasDB={listaCompras} produtosDB={produtosDB} fornecedoresDB={fornecedoresDB}
              produtosExtras={produtosExtras} categorias={CATEGORIAS_COMPRA}
              onSelect={(prod, forn, un) => { setFormProd(prod); setFormForn(forn); if (un) setFormUnMedida(un); }}
              onAddProduto={async (nome, unidade, cat) => {
                setProdutosExtras(prev => [...prev, { nome, unidade, cat }]);
                const supabase = createClient();
                const { error } = await supabase.from('produtos').insert({ id: `prod-${Date.now()}`, nome, unidade, categoria: cat, ativo: true });
                if (error) {
                  alert('Erro ao salvar produto: ' + error.message);
                  setProdutosExtras(prev => prev.filter(p => p.nome !== nome));
                  return;
                }
                const { data } = await supabase.from('produtos').select('*').order('nome');
                if (data) setProdutosDB(data);
              }}
            />
            {formForn && (
              <p className="mt-1.5 text-xs text-gray-400 flex items-center gap-1">
                <Truck size={11} /> Fornecedor: <strong className="text-gray-600">{formForn}</strong>
              </p>
            )}
          </div>

          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Quantidade</label>
              <input type="number" placeholder="0" min={0} step="0.01" value={formQtd}
                onChange={e => setFormQtd(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Un. Medida</label>
              <select value={formUnMedida} onChange={e => setFormUnMedida(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                {UNIDADES_MEDIDA.map(u => <option key={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Valor Unit. (R$)</label>
              <input type="number" placeholder="0,00" min={0} step="0.01" value={formVlrUnit}
                onChange={e => setFormVlrUnit(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Total (R$)</label>
              <input type="number" placeholder="0,00" value={valorTotal}
                onChange={e => setValorTotal(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
          </div>

          <div className="border-t border-gray-100 pt-3">
            <button type="button" onClick={() => setGerarBoleto(!gerarBoleto)}
              className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border-2 transition-all ${gerarBoleto ? 'border-purple-400 bg-purple-50' : 'border-gray-200 bg-gray-50 hover:border-gray-300'}`}>
              <span className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <FileText size={15} className={gerarBoleto ? 'text-purple-600' : 'text-gray-400'} />
                Gerar boleto automaticamente para esta compra
              </span>
              <div className={`w-8 h-4 rounded-full transition-colors relative ${gerarBoleto ? 'bg-purple-500' : 'bg-gray-300'}`}>
                <div className={`w-3 h-3 bg-white rounded-full absolute top-0.5 transition-transform shadow ${gerarBoleto ? 'translate-x-4' : 'translate-x-0.5'}`} />
              </div>
            </button>
            {gerarBoleto && (
              <div className="mt-3 p-4 bg-purple-50 border border-purple-200 rounded-xl space-y-3">
                <p className="text-xs font-semibold text-purple-900 flex items-center gap-1.5"><Link2 size={13} /> Boleto vinculado</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Fornecedor</label>
                    <input type="text" value={formForn || '—'} readOnly
                      className="w-full px-3 py-2 text-sm border border-purple-200 rounded-lg bg-white text-gray-600 cursor-default" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Vencimento *</label>
                    <input type="date" value={vencimentoBoleto} onChange={e => setVencimentoBoleto(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-purple-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-400 bg-white" />
                  </div>
                </div>
              </div>
            )}
          </div>

          {erro && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>}

          <div className="flex justify-end gap-3 pt-2">
            <button onClick={() => setModalOpen(false)} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button>
            <button onClick={handleSalvar} disabled={salvando}
              className="px-5 py-2 text-sm font-medium text-white rounded-lg flex items-center gap-2 disabled:opacity-60"
              style={{ backgroundColor: gerarBoleto ? '#7C3AED' : '#D97706' }}>
              {gerarBoleto && <FileText size={14} />}
              {salvando ? 'Salvando…' : gerarBoleto ? 'Salvar e Gerar Boleto' : 'Salvar Compra'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Modal de edição de compra */}
      <Modal open={editandoCompra !== null} onClose={() => setEditandoCompra(null)} title="Editar Compra" size="lg">
        {editandoCompra && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1.5">Unidade</label>
              <div className="grid grid-cols-2 gap-3">
                {unidades.map(u => (
                  <button key={u.id} onClick={() => setFormUnidade(u.id)}
                    className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border-2 text-sm font-medium transition-colors ${formUnidade === u.id ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700 hover:border-amber-300'}`}>
                    <Building2 size={14} /> {u.nome}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Data</label>
                <input type="date" value={formData} onChange={e => setFormData(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Categoria</label>
                <select value={formCategoria} onChange={e => setFormCategoria(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                  {CATEGORIAS_COMPRA.map(c => <option key={c}>{c}</option>)}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Produto *</label>
                <input autoFocus type="text" value={formProd} onChange={e => setFormProd(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Fornecedor</label>
                <input type="text" value={formForn} onChange={e => setFormForn(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Quantidade</label>
                <input type="number" placeholder="0" min={0} step="0.01" value={formQtd}
                  onChange={e => setFormQtd(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Un. Medida</label>
                <select value={formUnMedida} onChange={e => setFormUnMedida(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                  {UNIDADES_MEDIDA.map(u => <option key={u}>{u}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Valor Unit. (R$)</label>
                <input type="number" placeholder="0,00" min={0} step="0.01" value={formVlrUnit}
                  onChange={e => setFormVlrUnit(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Total (R$) *</label>
                <input type="number" placeholder="0,00" value={valorTotal}
                  onChange={e => setValorTotal(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
            </div>

            {erroEdit && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erroEdit}</p>}

            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setEditandoCompra(null)} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button>
              <button onClick={handleSalvarEditCompra} disabled={salvandoEdit}
                className="px-5 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-60" style={{ backgroundColor: '#D97706' }}>
                {salvandoEdit ? 'Salvando…' : 'Salvar Alterações'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal exportar compras */}
      <Modal open={expOpen} onClose={() => setExpOpen(false)} title="Exportar Compras (.xlsx)" size="sm">
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1.5">Unidade</label>
            <select value={expUnit} onChange={e => setExpUnit(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
              <option value="todas">Todas as unidades</option>
              {unidades.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
            </select>
          </div>
          <p className="text-xs text-gray-400">Período: {periodoLabel} · Respeita os filtros de data.</p>
          <div className="flex justify-end gap-3 pt-1">
            <button onClick={() => setExpOpen(false)} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50">Cancelar</button>
            <button onClick={handleExportCompras}
              className="flex items-center gap-2 px-5 py-2 text-sm font-medium text-white rounded-lg" style={{ backgroundColor: '#D97706' }}>
              <Download size={14} /> Baixar
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
