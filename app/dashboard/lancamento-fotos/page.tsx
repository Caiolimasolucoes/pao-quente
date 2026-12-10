'use client';

import { useState, useRef, useEffect } from 'react';
import Header from '@/components/layout/Header';
import { useUnit } from '@/contexts/UnitContext';
import { usePermissoes } from '@/contexts/PermissoesContext';
import { useFormasPagamento, type FormaPagamento } from '@/contexts/FormasPagamentoContext';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency } from '@/lib/utils';
import {
  Camera, Upload, Trash2, ArrowRight, CheckCircle2, AlertCircle, AlertTriangle,
  Loader2, TrendingUp, ShoppingCart, RotateCcw, Building2,
} from 'lucide-react';

type Tipo = 'entrada' | 'despesa';
type Etapa = 'captura' | 'processando' | 'revisao' | 'inserindo' | 'sucesso';

interface FotoItem {
  id: string;
  nome: string;
  preview: string;
  base64: string;
  tipo: Tipo;
}

interface FaturamentoResult {
  tipo: 'faturamento';
  data: string;
  valor: number;
  meios: Record<string, number>;
  observacoes: string;
}

interface DespesaItem {
  produto: string;
  quantidade: number | null;
  unidade: string;
  valor_unitario: number | null;
  valor_total: number;
  categoria: string;
}

interface DespesaResult {
  tipo: 'despesa';
  data: string;
  fornecedor: string;
  categoria_boleto: string;
  sub_categoria: string;
  itens: DespesaItem[];
  valor_total: number;
  observacoes: string;
}

type ProcessedResult = (FaturamentoResult | DespesaResult) & {
  fotoId: string;
  erro?: string;
  incluir: boolean;
  salvo?: boolean;
  custoUsd?: number;
};

interface ConsumoMes {
  fotos: { n: number; custo: number };
  insights: { n: number; custo: number };
}

const CHAVE_COTACAO = 'pq_cotacao_usd';
const COTACAO_PADRAO = 5.5;

async function buscarConsumo(): Promise<{ consumo: ConsumoMes | null; cotacaoSalva: number | null }> {
  let cotacaoSalva: number | null = null;
  try {
    const salva = Number(localStorage.getItem(CHAVE_COTACAO));
    if (salva > 0) cotacaoSalva = salva;
  } catch { /* localStorage indisponível */ }

  const agora = new Date();
  const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1).toISOString();
  const { data, error } = await createClient()
    .from('uso_ia')
    .select('rota, custo_usd')
    .gte('criado_em', inicioMes);
  if (error) return { consumo: null, cotacaoSalva };

  const consumo: ConsumoMes = { fotos: { n: 0, custo: 0 }, insights: { n: 0, custo: 0 } };
  for (const row of data ?? []) {
    const alvo = row.rota === 'gerar-insights' ? consumo.insights : consumo.fotos;
    alvo.n++;
    alvo.custo += Number(row.custo_usd);
  }
  return { consumo, cotacaoSalva };
}

function formatUsd(v: number) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2,
  }).format(v);
}

interface RespostaDespesa {
  data?: string;
  fornecedor?: string;
  categoria_boleto?: string;
  sub_categoria?: string;
  itens?: DespesaItem[];
  valor_total?: number | string;
  observacoes?: string;
}

function mensagemErro(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

interface Aviso {
  faturamentoExistente?: number;
  duplicado?: boolean;
}

interface CategoriaBoleto {
  nome: string;
  subcategorias: string[] | null;
}

const CATEGORIA_INSUMOS = 'Compra de Insumos';
const TOLERANCIA = 0.05;
const MEIOS_PADRAO = ['pix', 'debito', 'visa', 'mastercard', 'elo', 'dinheiro'];

function resizeImage(file: File, maxDim = 1200, quality = 0.7): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) { height = Math.round(height * maxDim / width); width = maxDim; }
          else { width = Math.round(width * maxDim / height); height = maxDim; }
        }
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')!.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality).split(',')[1]);
      };
      img.onerror = reject;
      img.src = reader.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function novoId(prefixo: string) {
  return `${prefixo}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function arred(n: number) {
  return Math.round(n * 100) / 100;
}

function alertasDoResultado(r: ProcessedResult): string[] {
  const alertas: string[] = [];
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const data = new Date(r.data + 'T12:00:00');
  if (isNaN(data.getTime())) {
    alertas.push('Data inválida — confira.');
  } else {
    const dias = (hoje.getTime() - data.getTime()) / 86_400_000;
    if (dias < -1) alertas.push('Data no futuro — confira o dia e o ano.');
    else if (dias > 60) alertas.push('Data com mais de 60 dias — confira o ano.');
  }

  if (r.tipo === 'faturamento') {
    const soma = Object.values(r.meios || {}).reduce((s, v) => s + Number(v || 0), 0);
    if (Math.abs(soma - r.valor) > TOLERANCIA) {
      alertas.push(`Soma dos meios (${formatCurrency(soma)}) diferente do total (${formatCurrency(r.valor)}).`);
    }
    if ((r.meios?.dinheiro ?? 0) < 0) alertas.push('Dinheiro ficou negativo — confira o total.');
  } else {
    if (!(r.valor_total > 0)) alertas.push('Valor total da despesa está zerado.');
    if (r.categoria_boleto === CATEGORIA_INSUMOS && r.itens.length > 0) {
      const soma = r.itens.reduce((s, i) => s + Number(i.valor_total || 0), 0);
      if (Math.abs(soma - r.valor_total) > TOLERANCIA) {
        alertas.push(`Soma dos itens (${formatCurrency(soma)}) diferente do total (${formatCurrency(r.valor_total)}).`);
      }
    }
  }
  return alertas;
}

async function buscarAvisos(resultados: ProcessedResult[], unidadeId: string): Promise<Record<string, Aviso>> {
  const supabase = createClient();
  const avisos: Record<string, Aviso> = {};
  const validos = resultados.filter(r => !r.erro && !r.salvo && r.data);

  const datasFat = [...new Set(validos.filter(r => r.tipo === 'faturamento').map(r => r.data))];
  if (datasFat.length) {
    const { data } = await supabase
      .from('faturamento_diario')
      .select('data, valor')
      .eq('unidade_id', unidadeId)
      .in('data', datasFat);
    const porData = new Map((data ?? []).map(d => [d.data, Number(d.valor)]));
    for (const r of validos) {
      if (r.tipo === 'faturamento' && porData.has(r.data)) {
        avisos[r.fotoId] = { faturamentoExistente: porData.get(r.data) };
      }
    }
  }

  const despesas = validos.filter((r): r is DespesaResult & ProcessedResult => r.tipo === 'despesa');
  const datasDesp = [...new Set(despesas.map(r => r.data))];
  if (datasDesp.length) {
    const { data } = await supabase
      .from('boletos')
      .select('fornecedor, vencimento, valor')
      .eq('unidade_id', unidadeId)
      .in('vencimento', datasDesp);
    for (const r of despesas) {
      const dup = (data ?? []).some(b =>
        b.vencimento === r.data
        && Math.abs(Number(b.valor) - r.valor_total) <= TOLERANCIA
        && (b.fornecedor ?? '').trim().toLowerCase() === (r.fornecedor || '-').trim().toLowerCase(),
      );
      if (dup) avisos[r.fotoId] = { duplicado: true };
    }
  }
  return avisos;
}

async function recalcularMeiosMes(unidadeId: string, data: string, formas: FormaPagamento[]) {
  const supabase = createClient();
  const dataObj = new Date(data + 'T12:00:00');
  const ano = dataObj.getFullYear();
  const mes = dataObj.getMonth();
  const mesStr = String(mes + 1).padStart(2, '0');
  const fimMes = mes < 11 ? `${ano}-${String(mes + 2).padStart(2, '0')}-01` : `${ano + 1}-01-01`;

  const { data: diasMes } = await supabase
    .from('faturamento_diario')
    .select('meios')
    .eq('unidade_id', unidadeId)
    .gte('data', `${ano}-${mesStr}-01`)
    .lt('data', fimMes);

  const totais: Record<string, number> = {};
  for (const row of diasMes || []) {
    for (const [formaId, val] of Object.entries((row.meios || {}) as Record<string, number>)) {
      totais[formaId] = (totais[formaId] || 0) + Number(val);
    }
  }

  for (const f of formas.filter(f => f.ativo)) {
    const total = totais[f.id] || 0;
    if (total > 0) {
      await supabase.from('meios_pagamento').upsert(
        { unidade_id: unidadeId, ano, mes, forma: f.nome, valor: arred(total), cor: f.cor },
        { onConflict: 'unidade_id,ano,mes,forma' },
      );
    }
  }
}

function subcategoriaInsumos(itens: DespesaItem[], subcats: string[]): string {
  const porCat: Record<string, number> = {};
  for (const i of itens) porCat[i.categoria] = (porCat[i.categoria] || 0) + Number(i.valor_total || 0);
  const maior = Object.entries(porCat).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (maior && subcats.includes(maior)) return maior;
  return subcats.includes('Mercearia') ? 'Mercearia' : (subcats[0] ?? '');
}

export default function LancamentoFotosPage() {
  const { unidades } = useUnit();
  const { unidadeRestrita } = usePermissoes();
  const { formas } = useFormasPagamento();
  const [unidadeEscolhida, setUnidadeEscolhida] = useState('1');
  const unidadeId = unidadeRestrita ?? unidadeEscolhida;
  const [fotos, setFotos] = useState<FotoItem[]>([]);
  const [resultados, setResultados] = useState<ProcessedResult[]>([]);
  const [avisos, setAvisos] = useState<Record<string, Aviso>>({});
  const [categoriasBoleto, setCategoriasBoleto] = useState<CategoriaBoleto[]>([]);
  const [etapa, setEtapa] = useState<Etapa>('captura');
  const [progresso, setProgresso] = useState({ atual: 0, total: 0 });
  const [erroGeral, setErroGeral] = useState('');
  const [resumoFinal, setResumoFinal] = useState({ faturamento: 0, compras: 0, boletos: 0 });
  const [consumo, setConsumo] = useState<ConsumoMes | null>(null);
  const [consumoIndisponivel, setConsumoIndisponivel] = useState(false);
  const [cotacao, setCotacao] = useState(COTACAO_PADRAO);
  const cameraRef = useRef<HTMLInputElement>(null);

  function aplicarConsumo(r: Awaited<ReturnType<typeof buscarConsumo>>) {
    if (r.cotacaoSalva) setCotacao(r.cotacaoSalva);
    setConsumoIndisponivel(r.consumo === null);
    setConsumo(r.consumo);
  }

  function carregarConsumo() {
    buscarConsumo().then(aplicarConsumo);
  }

  useEffect(() => {
    buscarConsumo().then(aplicarConsumo);
  }, []);

  function alterarCotacao(valor: number) {
    setCotacao(valor);
    try { localStorage.setItem(CHAVE_COTACAO, String(valor)); } catch { /* ignora */ }
  }

  useEffect(() => {
    createClient()
      .from('categorias_boleto')
      .select('nome, subcategorias')
      .order('nome')
      .then(({ data }) => setCategoriasBoleto((data ?? []).filter(c => c.nome !== 'Teste Boleto')));
  }, []);

  const assinaturaRevisao = etapa === 'revisao'
    ? unidadeId + '|' + resultados.map(r =>
        `${r.fotoId}:${r.data}:${r.tipo === 'despesa' ? `${r.fornecedor}:${r.valor_total}` : ''}:${r.salvo ? 1 : 0}`,
      ).join(',')
    : '';

  useEffect(() => {
    if (!assinaturaRevisao) return;
    let cancelado = false;
    const t = setTimeout(async () => {
      const novos = await buscarAvisos(resultados, unidadeId);
      if (!cancelado) setAvisos(novos);
    }, 400);
    return () => { cancelado = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinaturaRevisao]);

  async function handleCapture(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const files = Array.from(input.files ?? []);
    input.value = '';
    for (const file of files) {
      try {
        const base64 = await resizeImage(file);
        setFotos(prev => [...prev, {
          id: novoId('foto'),
          nome: file.name,
          preview: URL.createObjectURL(file),
          base64,
          tipo: 'entrada',
        }]);
      } catch {
        setErroGeral(`Não foi possível ler a imagem "${file.name}".`);
      }
    }
  }

  function setTipo(id: string, tipo: Tipo) {
    setFotos(prev => prev.map(f => f.id === id ? { ...f, tipo } : f));
  }

  function removerFoto(id: string) {
    setFotos(prev => {
      const foto = prev.find(f => f.id === id);
      if (foto) URL.revokeObjectURL(foto.preview);
      return prev.filter(f => f.id !== id);
    });
  }

  function normalizarDespesa(data: RespostaDespesa): Omit<DespesaResult, 'tipo'> {
    const cat = categoriasBoleto.find(c => c.nome === data.categoria_boleto);
    const categoria_boleto = cat ? cat.nome : CATEGORIA_INSUMOS;
    const subcats = categoriasBoleto.find(c => c.nome === categoria_boleto)?.subcategorias ?? [];
    const itens: DespesaItem[] = categoria_boleto === CATEGORIA_INSUMOS && Array.isArray(data.itens) ? data.itens : [];
    let sub_categoria = data.sub_categoria && subcats.includes(data.sub_categoria) ? data.sub_categoria : '';
    if (!sub_categoria && categoria_boleto === CATEGORIA_INSUMOS) sub_categoria = subcategoriaInsumos(itens, subcats);
    return {
      data: data.data ?? '',
      fornecedor: data.fornecedor ?? '',
      categoria_boleto,
      sub_categoria,
      itens,
      valor_total: Number(data.valor_total) || 0,
      observacoes: data.observacoes ?? '',
    };
  }

  async function processar() {
    if (fotos.length === 0) return;
    setEtapa('processando');
    setProgresso({ atual: 0, total: fotos.length });
    setErroGeral('');
    const results: ProcessedResult[] = [];

    for (let i = 0; i < fotos.length; i++) {
      const foto = fotos[i];
      setProgresso({ atual: i + 1, total: fotos.length });
      const tipoResultado = foto.tipo === 'entrada' ? 'faturamento' : 'despesa';
      try {
        const res = await fetch('/api/processar-foto', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: foto.base64, tipo: foto.tipo }),
        });
        const data = await res.json().catch(() => ({ error: `Erro ${res.status} no servidor` }));
        const custoUsd: number | undefined = data._uso?.custo_usd;
        if (data.error) {
          results.push({ tipo: tipoResultado, fotoId: foto.id, erro: data.error, incluir: false, custoUsd } as ProcessedResult);
        } else if (tipoResultado === 'faturamento') {
          const meios: Record<string, number> = {};
          for (const k of MEIOS_PADRAO) meios[k] = arred(Number(data.meios?.[k]) || 0);
          results.push({
            tipo: 'faturamento', data: data.data ?? '', valor: Number(data.valor) || 0, meios,
            observacoes: data.observacoes ?? '', fotoId: foto.id, incluir: true, custoUsd,
          });
        } else {
          results.push({ tipo: 'despesa', ...normalizarDespesa(data), fotoId: foto.id, incluir: true, custoUsd });
        }
      } catch (err) {
        results.push({ tipo: tipoResultado, fotoId: foto.id, erro: mensagemErro(err), incluir: false } as ProcessedResult);
      }
    }

    const novosAvisos = await buscarAvisos(results, unidadeId);
    setAvisos(novosAvisos);
    setResultados(results.map(r => novosAvisos[r.fotoId]?.duplicado ? { ...r, incluir: false } : r));
    setEtapa('revisao');
    carregarConsumo();
  }

  function atualizar(idx: number, patch: Partial<FaturamentoResult> | Partial<DespesaResult> | { incluir: boolean }) {
    setResultados(prev => prev.map((r, i) => i === idx ? { ...r, ...patch } as ProcessedResult : r));
  }

  async function confirmarLancamentos() {
    setEtapa('inserindo');
    setErroGeral('');
    const supabase = createClient();
    let countFat = 0, countCompras = 0, countBoletos = 0;
    const mesesFat = new Set<string>();
    const atualizados = [...resultados];

    try {
      for (let idx = 0; idx < atualizados.length; idx++) {
        const r = atualizados[idx];
        if (!r.incluir || r.erro || r.salvo) continue;

        if (r.tipo === 'faturamento') {
          const { error } = await supabase.from('faturamento_diario').upsert({
            id: `fat-${unidadeId}-${r.data}`,
            unidade_id: unidadeId,
            data: r.data,
            valor: arred(r.valor),
            meios: r.meios || {},
          }, { onConflict: 'unidade_id,data' });
          if (error) throw new Error(`Faturamento ${r.data}: ${error.message}`);
          countFat++;
          mesesFat.add(r.data);
        } else {
          const fornecedor = r.fornecedor.trim() || '-';
          const ehInsumo = r.categoria_boleto === CATEGORIA_INSUMOS && r.itens.length > 0;

          const boletoId = novoId('b');
          const { error: errBoleto } = await supabase.from('boletos').insert({
            id: boletoId,
            unidade_id: unidadeId,
            fornecedor,
            categoria: r.categoria_boleto,
            sub_categoria: r.sub_categoria || null,
            valor: arred(r.valor_total),
            vencimento: r.data,
            status: 'pago',
            vinculado_compra: ehInsumo,
            data_pagamento: r.data,
            valor_pago: arred(r.valor_total),
          });
          if (errBoleto) throw new Error(`Boleto ${fornecedor}: ${errBoleto.message}`);
          countBoletos++;

          if (ehInsumo) {
            const { error } = await supabase.from('compras').insert(r.itens.map(item => ({
              id: novoId('c'),
              unidade_id: unidadeId,
              data: r.data,
              produto: item.produto,
              fornecedor,
              categoria: item.categoria || 'Mercearia',
              quantidade: item.quantidade,
              unidade: item.unidade || 'UN',
              valor_unitario: item.valor_unitario,
              valor_total: arred(item.valor_total),
            })));
            if (error) {
              await supabase.from('boletos').delete().eq('id', boletoId);
              countBoletos--;
              throw new Error(`Itens de ${fornecedor}: ${error.message}`);
            }
            countCompras += r.itens.length;
          }
        }
        atualizados[idx] = { ...r, salvo: true };
      }

      const mesesVistos = new Set<string>();
      for (const data of mesesFat) {
        const chave = data.slice(0, 7);
        if (mesesVistos.has(chave)) continue;
        mesesVistos.add(chave);
        await recalcularMeiosMes(unidadeId, data, formas);
      }

      setResultados(atualizados);
      setResumoFinal({ faturamento: countFat, compras: countCompras, boletos: countBoletos });
      setEtapa('sucesso');
    } catch (err) {
      setResultados(atualizados);
      setErroGeral(`${mensagemErro(err)}. Os lançamentos marcados como "Salvo" já foram gravados; corrija e confirme de novo para gravar o restante.`);
      setEtapa('revisao');
    }
  }

  function recomecar() {
    fotos.forEach(f => URL.revokeObjectURL(f.preview));
    setFotos([]);
    setResultados([]);
    setAvisos({});
    setEtapa('captura');
    setErroGeral('');
  }

  const pendentes = resultados.filter(r => r.incluir && !r.erro && !r.salvo);
  const unidadeNome = unidades.find(u => u.id === unidadeId)?.nome ?? unidadeId;

  return (
    <>
      <Header title="Lançamento por Foto" />

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-2xl mx-auto space-y-6">

          <div className="flex items-center gap-3 bg-white rounded-xl border border-gray-200 px-4 py-3">
            <Building2 size={18} className="text-amber-600 flex-shrink-0" />
            <span className="text-sm font-medium text-gray-700">Unidade:</span>
            {unidadeRestrita ? (
              <span className="text-sm font-semibold text-gray-900 flex-1">{unidadeNome}</span>
            ) : (
              <select
                value={unidadeId}
                onChange={e => setUnidadeEscolhida(e.target.value)}
                disabled={etapa === 'processando' || etapa === 'inserindo'}
                className="text-sm font-semibold text-gray-900 bg-transparent border-none outline-none flex-1"
              >
                {unidades.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
              </select>
            )}
          </div>

          {erroGeral && etapa === 'captura' && (
            <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-start gap-2">
              <AlertCircle size={16} className="text-red-500 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-red-700">{erroGeral}</p>
            </div>
          )}

          {etapa === 'captura' && (
            <>
              <div className="bg-white rounded-2xl border-2 border-dashed border-amber-300 p-8 text-center">
                <input
                  ref={cameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleCapture}
                  className="hidden"
                />

                <div className="space-y-4">
                  <div className="w-16 h-16 bg-amber-100 rounded-2xl flex items-center justify-center mx-auto">
                    <Camera size={32} className="text-amber-600" />
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900">Capturar Comprovantes</h3>
                    <p className="text-sm text-gray-500 mt-1">Tire uma foto de cada vez ou selecione várias da galeria</p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 justify-center">
                    <button
                      onClick={() => cameraRef.current?.click()}
                      className="inline-flex items-center justify-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold px-6 py-3 rounded-xl transition-colors text-sm"
                    >
                      <Camera size={18} /> Tirar Foto
                    </button>
                    <label className="inline-flex items-center justify-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold px-6 py-3 rounded-xl transition-colors text-sm cursor-pointer">
                      <Upload size={18} /> Galeria
                      <input type="file" accept="image/*" multiple onChange={handleCapture} className="hidden" />
                    </label>
                  </div>
                </div>
              </div>

              {fotos.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-gray-700">{fotos.length} foto{fotos.length > 1 ? 's' : ''} capturada{fotos.length > 1 ? 's' : ''}</h3>
                    <button onClick={recomecar} className="text-xs text-red-500 hover:text-red-700">
                      Limpar tudo
                    </button>
                  </div>

                  <div className="space-y-2">
                    {fotos.map((foto) => (
                      <div key={foto.id} className="bg-white rounded-xl border border-gray-200 p-3 flex items-center gap-3">
                        <img src={foto.preview} alt="Comprovante" className="w-16 h-16 object-cover rounded-lg flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-gray-500 truncate">{foto.nome}</p>
                          <div className="flex gap-1.5 mt-2">
                            <button
                              onClick={() => setTipo(foto.id, 'entrada')}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                                foto.tipo === 'entrada'
                                  ? 'bg-green-100 text-green-700 ring-2 ring-green-500'
                                  : 'bg-gray-50 text-gray-400 hover:bg-green-50'
                              }`}
                            >
                              <TrendingUp size={12} /> Entrada
                            </button>
                            <button
                              onClick={() => setTipo(foto.id, 'despesa')}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                                foto.tipo === 'despesa'
                                  ? 'bg-red-100 text-red-700 ring-2 ring-red-500'
                                  : 'bg-gray-50 text-gray-400 hover:bg-red-50'
                              }`}
                            >
                              <ShoppingCart size={12} /> Despesa
                            </button>
                          </div>
                        </div>
                        <button
                          onClick={() => removerFoto(foto.id)}
                          aria-label="Remover foto"
                          className="text-gray-300 hover:text-red-500 transition-colors p-1 flex-shrink-0"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                  </div>

                  <button
                    onClick={processar}
                    className="w-full flex items-center justify-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 rounded-xl transition-colors"
                  >
                    <ArrowRight size={18} /> Processar {fotos.length} foto{fotos.length > 1 ? 's' : ''}
                  </button>
                </div>
              )}
            </>
          )}

          {etapa === 'processando' && (
            <div className="bg-white rounded-2xl border border-gray-200 p-8 text-center space-y-4">
              <Loader2 size={40} className="text-amber-600 animate-spin mx-auto" />
              <div>
                <h3 className="text-lg font-semibold text-gray-900">Processando fotos...</h3>
                <p className="text-sm text-gray-500 mt-1">Analisando foto {progresso.atual} de {progresso.total}</p>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-2">
                <div
                  className="bg-amber-500 h-2 rounded-full transition-all duration-500"
                  style={{ width: `${(progresso.atual / Math.max(progresso.total, 1)) * 100}%` }}
                />
              </div>
            </div>
          )}

          {etapa === 'revisao' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-gray-900">Revisar Lançamentos</h3>
                <button onClick={recomecar} className="text-xs text-gray-500 hover:text-gray-700 flex items-center gap-1">
                  <RotateCcw size={12} /> Recomeçar
                </button>
              </div>

              {erroGeral && (
                <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-start gap-2">
                  <AlertCircle size={16} className="text-red-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-700">{erroGeral}</p>
                </div>
              )}

              {resultados.map((r, idx) => {
                const foto = fotos.find(f => f.id === r.fotoId);
                const aviso = avisos[r.fotoId];
                const alertas = r.erro || r.salvo ? [] : alertasDoResultado(r);
                return (
                  <div
                    key={r.fotoId}
                    className={`bg-white rounded-xl border ${r.incluir || r.salvo ? 'border-gray-200' : 'border-gray-100 opacity-60'} overflow-hidden`}
                  >
                    <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-100">
                      {foto && (
                        <a href={foto.preview} target="_blank" rel="noreferrer" className="flex-shrink-0">
                          <img src={foto.preview} alt="Foto do comprovante" className="w-12 h-12 object-cover rounded-lg" />
                        </a>
                      )}
                      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-2">
                        {r.tipo === 'faturamento' ? (
                          <span className="text-xs font-semibold text-green-700 bg-green-100 px-2 py-0.5 rounded">ENTRADA</span>
                        ) : (
                          <span className="text-xs font-semibold text-red-700 bg-red-100 px-2 py-0.5 rounded">DESPESA</span>
                        )}
                        {r.erro && <span className="text-xs text-red-500">{r.erro}</span>}
                        {r.custoUsd !== undefined && (
                          <span className="text-[11px] text-gray-400 w-full">
                            Leitura IA: {formatUsd(r.custoUsd)} (≈ {formatCurrency(r.custoUsd * cotacao)})
                          </span>
                        )}
                      </div>
                      {r.salvo ? (
                        <span className="flex items-center gap-1 text-xs font-semibold text-green-700">
                          <CheckCircle2 size={14} /> Salvo
                        </span>
                      ) : !r.erro && (
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={r.incluir}
                            onChange={() => atualizar(idx, { incluir: !r.incluir })}
                            className="accent-amber-600 w-4 h-4"
                          />
                          <span className="text-xs text-gray-500">Incluir</span>
                        </label>
                      )}
                    </div>

                    {!r.erro && !r.salvo && (aviso || alertas.length > 0) && (
                      <div className="px-4 pt-3 space-y-1.5">
                        {aviso?.faturamentoExistente !== undefined && (
                          <Alerta texto={`Já existe faturamento de ${formatCurrency(aviso.faturamentoExistente)} neste dia — será substituído.`} />
                        )}
                        {aviso?.duplicado && (
                          <Alerta texto="Possível duplicado: já existe boleto com mesmo fornecedor, data e valor. Marque “Incluir” só se for outro pagamento." />
                        )}
                        {alertas.map(a => <Alerta key={a} texto={a} />)}
                      </div>
                    )}

                    {!r.erro && !r.salvo && r.incluir && (
                      <div className="px-4 py-3">
                        {r.tipo === 'faturamento' ? (
                          <FaturamentoReview data={r} onChange={patch => atualizar(idx, patch)} />
                        ) : (
                          <DespesaReview data={r} categorias={categoriasBoleto} onChange={patch => atualizar(idx, patch)} />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                onClick={confirmarLancamentos}
                disabled={pendentes.length === 0}
                className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white font-semibold py-3.5 rounded-xl transition-colors"
              >
                <CheckCircle2 size={18} /> Confirmar {pendentes.length} lançamento{pendentes.length === 1 ? '' : 's'} em {unidadeNome}
              </button>
            </div>
          )}

          {etapa === 'inserindo' && (
            <div className="bg-white rounded-2xl border border-gray-200 p-8 text-center space-y-4">
              <Loader2 size={40} className="text-green-600 animate-spin mx-auto" />
              <h3 className="text-lg font-semibold text-gray-900">Salvando no sistema...</h3>
            </div>
          )}

          {etapa === 'sucesso' && (
            <div className="bg-white rounded-2xl border border-green-200 p-8 text-center space-y-4">
              <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} className="text-green-600" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900">Lançamentos concluídos!</h3>
              <div className="text-sm text-gray-600 space-y-1">
                {resumoFinal.faturamento > 0 && <p>{resumoFinal.faturamento} dia{resumoFinal.faturamento > 1 ? 's' : ''} de faturamento</p>}
                {resumoFinal.compras > 0 && <p>{resumoFinal.compras} ite{resumoFinal.compras > 1 ? 'ns' : 'm'} de compra de insumos</p>}
                {resumoFinal.boletos > 0 && <p>{resumoFinal.boletos} boleto{resumoFinal.boletos > 1 ? 's' : ''}</p>}
              </div>
              <button
                onClick={recomecar}
                className="inline-flex items-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold px-6 py-3 rounded-xl transition-colors text-sm"
              >
                <Camera size={18} /> Novo Lançamento
              </button>
            </div>
          )}

          <PainelConsumo
            consumo={consumo}
            indisponivel={consumoIndisponivel}
            cotacao={cotacao}
            onCotacao={alterarCotacao}
          />
        </div>
      </div>
    </>
  );
}

function PainelConsumo({ consumo, indisponivel, cotacao, onCotacao }: {
  consumo: ConsumoMes | null;
  indisponivel: boolean;
  cotacao: number;
  onCotacao: (v: number) => void;
}) {
  const mes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const total = consumo ? consumo.fotos.custo + consumo.insights.custo : 0;
  const mediaFoto = consumo && consumo.fotos.n > 0 ? consumo.fotos.custo / consumo.fotos.n : 0;
  const linha = (rotulo: string, valor: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-gray-500">{rotulo}</span>
      <span className="font-semibold text-gray-800 text-right">{valor}</span>
    </div>
  );
  const usdBrl = (v: number) => `${formatUsd(v)} (≈ ${formatCurrency(v * cotacao)})`;

  return (
    <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">Consumo de IA — {mes}</h3>
        <span className="text-[11px] text-gray-400">Claude Sonnet 4.6</span>
      </div>

      {indisponivel ? (
        <p className="text-xs text-gray-500">
          Registro de consumo ainda não ativado. Rode o arquivo <code>supabase/patch_uso_ia.sql</code> no SQL Editor do Supabase.
        </p>
      ) : !consumo ? (
        <p className="text-xs text-gray-400">Carregando…</p>
      ) : (
        <>
          {linha(`Leituras de foto (${consumo.fotos.n})`, usdBrl(consumo.fotos.custo))}
          {consumo.fotos.n > 0 && linha('Média por foto', usdBrl(mediaFoto))}
          {consumo.insights.n > 0 && linha(`Insights Financeiros (${consumo.insights.n})`, usdBrl(consumo.insights.custo))}
          <div className="border-t border-gray-100 pt-2">
            {linha('Total do mês', usdBrl(total))}
          </div>
        </>
      )}

      <label className="flex items-center justify-end gap-2 text-[11px] text-gray-400">
        Cotação do dólar (R$)
        <input
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          value={cotacao}
          onChange={e => onCotacao(parseFloat(e.target.value) || 0)}
          className="w-16 border border-gray-200 rounded px-1.5 py-0.5 text-xs text-gray-700 text-right"
        />
      </label>
    </div>
  );
}

function Alerta({ texto }: { texto: string }) {
  return (
    <div className="flex items-start gap-1.5 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
      <AlertTriangle size={13} className="text-amber-600 flex-shrink-0 mt-0.5" />
      <p className="text-xs text-amber-800">{texto}</p>
    </div>
  );
}

const campoClasse = 'w-full mt-1 border border-gray-200 rounded-lg px-3 py-2 text-sm';
const rotuloClasse = 'text-[11px] font-medium text-gray-500 uppercase';
const NOMES_MEIOS: Record<string, string> = {
  pix: 'Pix', debito: 'Débito', visa: 'Visa', mastercard: 'Mastercard', elo: 'Elo', dinheiro: 'Dinheiro',
};

function FaturamentoReview({ data, onChange }: { data: FaturamentoResult; onChange: (p: Partial<FaturamentoResult>) => void }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={rotuloClasse}>Data</label>
          <input type="date" value={data.data} onChange={e => onChange({ data: e.target.value })} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Total</label>
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            value={data.valor}
            onChange={e => onChange({ valor: parseFloat(e.target.value) || 0 })}
            className={`${campoClasse} font-semibold text-green-700`}
          />
        </div>
      </div>

      <div>
        <label className={rotuloClasse}>Meios de Pagamento</label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1">
          {Object.entries(data.meios).map(([key, val]) => (
            <div key={key}>
              <span className="text-[10px] text-gray-500 block">{NOMES_MEIOS[key] ?? key}</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={val}
                onChange={e => onChange({ meios: { ...data.meios, [key]: parseFloat(e.target.value) || 0 } })}
                className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-800"
              />
            </div>
          ))}
        </div>
      </div>

      {data.observacoes && (
        <p className="text-xs text-gray-500 bg-gray-50 rounded-lg px-3 py-2">{data.observacoes}</p>
      )}
    </div>
  );
}

// Recalcula o item (qtd × unitário) e o total da despesa (soma dos itens), para o boleto bater com as compras.
function atualizarItem(data: DespesaResult, idx: number, patch: Partial<DespesaItem>): Partial<DespesaResult> {
  const itens = data.itens.map((item, i) => {
    if (i !== idx) return item;
    const novo = { ...item, ...patch };
    const qtd = Number(novo.quantidade);
    const unit = Number(novo.valor_unitario);
    if (qtd > 0 && unit > 0) novo.valor_total = arred(qtd * unit);
    return novo;
  });
  return { itens, valor_total: arred(itens.reduce((s, it) => s + Number(it.valor_total || 0), 0)) };
}

function DespesaReview({ data, categorias, onChange }: {
  data: DespesaResult;
  categorias: CategoriaBoleto[];
  onChange: (p: Partial<DespesaResult>) => void;
}) {
  const subcats = categorias.find(c => c.nome === data.categoria_boleto)?.subcategorias ?? [];
  const ehInsumo = data.categoria_boleto === CATEGORIA_INSUMOS;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={rotuloClasse}>Data</label>
          <input type="date" value={data.data} onChange={e => onChange({ data: e.target.value })} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Fornecedor</label>
          <input type="text" value={data.fornecedor} onChange={e => onChange({ fornecedor: e.target.value })} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Categoria</label>
          <select
            value={data.categoria_boleto}
            onChange={e => {
              const nova = categorias.find(c => c.nome === e.target.value);
              onChange({ categoria_boleto: e.target.value, sub_categoria: nova?.subcategorias?.[0] ?? '' });
            }}
            className={campoClasse}
          >
            {categorias.map(c => <option key={c.nome} value={c.nome}>{c.nome}</option>)}
          </select>
        </div>
        <div>
          <label className={rotuloClasse}>Subcategoria</label>
          <select
            value={data.sub_categoria}
            onChange={e => onChange({ sub_categoria: e.target.value })}
            className={campoClasse}
          >
            <option value="">—</option>
            {subcats.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>

      {ehInsumo && data.itens.length > 0 && (
        <div>
          <label className={rotuloClasse}>Itens (vão para Gestão de Compras)</label>
          <p className="text-[11px] text-gray-400 mt-0.5">Corrija a quantidade ou o valor unitário se a nota estiver confusa. O total é refeito sozinho.</p>
          <div className="mt-1.5 space-y-1.5">
            {data.itens.map((item, i) => (
              <div key={i} className="bg-gray-50 rounded-lg px-3 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-gray-800 truncate">{item.produto}</p>
                  <span className="text-sm font-semibold text-red-700 flex-shrink-0">{formatCurrency(item.valor_total)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500">
                  <label className="flex items-center gap-1">
                    Qtd
                    <input
                      type="number"
                      inputMode="decimal"
                      step="any"
                      min="0"
                      value={item.quantidade ?? ''}
                      onChange={e => onChange(atualizarItem(data, i, { quantidade: e.target.value === '' ? null : parseFloat(e.target.value) }))}
                      className="w-16 border border-gray-200 rounded px-1.5 py-1 text-xs text-gray-800 text-right bg-white"
                    />
                    {item.unidade}
                  </label>
                  <label className="flex items-center gap-1">
                    × R$
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      value={item.valor_unitario ?? ''}
                      onChange={e => onChange(atualizarItem(data, i, { valor_unitario: e.target.value === '' ? null : parseFloat(e.target.value) }))}
                      className="w-20 border border-gray-200 rounded px-1.5 py-1 text-xs text-gray-800 text-right bg-white"
                    />
                  </label>
                  <span>· {item.categoria}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!ehInsumo && data.itens.length > 0 && (
        <p className="text-xs text-gray-500">Categoria fora de insumos: os {data.itens.length} itens lidos não serão gravados em Compras, só o boleto.</p>
      )}

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-gray-100">
        <span className="text-xs text-gray-500">Total da despesa</span>
        <input
          type="number"
          inputMode="decimal"
          step="0.01"
          value={data.valor_total}
          onChange={e => onChange({ valor_total: parseFloat(e.target.value) || 0 })}
          className="w-32 border border-gray-200 rounded-lg px-2 py-1.5 text-sm font-bold text-red-700 text-right"
        />
      </div>

      {data.observacoes && (
        <p className="text-xs text-gray-500 bg-gray-50 rounded-lg px-3 py-2">{data.observacoes}</p>
      )}
    </div>
  );
}
