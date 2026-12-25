'use client';

import { useState } from 'react';
import { Building2, Link2 } from 'lucide-react';
import FornecedorAutocomplete from '@/components/boletos/FornecedorAutocomplete';
import { createClient } from '@/lib/supabase/client';
import type { Boleto } from '@/lib/boletos';
import { formatCurrency, hojeISO } from '@/lib/utils';

const CAMPO = 'w-full min-h-11 px-3 py-2 text-base sm:text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';
const ROTULO = 'block text-sm font-medium text-gray-700 mb-1.5';

/** Cadastro e edição de boleto. `boleto` nulo = novo. */
export default function FormBoleto({ boleto, unidadePadrao, unidades, categorias, fornecedoresDB, fornExtras, onAddFornecedor, onSalvo, onCancelar }: {
  boleto: Boleto | null;
  unidadePadrao: string;
  unidades: { id: string; nome: string }[];
  categorias: { nome: string; subs: string[] }[];
  fornecedoresDB: { id: string; nome: string; categoria: string }[];
  fornExtras: { nome: string; categoria: string }[];
  onAddFornecedor: (nome: string, cat: string) => void;
  onSalvo: () => Promise<void>;
  onCancelar: () => void;
}) {
  const [unidade, setUnidade]       = useState(boleto?.unidade_id || unidadePadrao);
  const [forn, setForn]             = useState(boleto?.fornecedor ?? '');
  const [cat, setCat]               = useState(boleto?.categoria ?? '');
  const [subCat, setSubCat]         = useState(boleto?.sub_categoria ?? '');
  const [valor, setValor]           = useState(boleto ? String(boleto.valor) : '');
  const [venc, setVenc]             = useState(boleto?.vencimento ?? '');
  const [pago, setPago]             = useState(boleto?.status === 'pago');
  const [valorPago, setValorPago]   = useState(boleto?.valor_pago != null ? String(boleto.valor_pago) : '');
  const [dataPago, setDataPago]     = useState(boleto?.status === 'pago' ? boleto.data_pagamento ?? '' : hojeISO());
  const [vinculado, setVinculado]   = useState(!!boleto?.vinculado_compra);
  const [salvando, setSalvando]     = useState(false);
  const [erro, setErro]             = useState('');

  const subConhecida = categorias.some(c => c.subs.includes(subCat));
  const diferenca = valorPago && valor ? parseFloat(valorPago) - parseFloat(valor) : 0;

  async function salvar() {
    if (!unidade) { setErro('Selecione a unidade.'); return; }
    if (!forn) { setErro('Selecione um fornecedor.'); return; }
    if (!(parseFloat(valor) > 0)) { setErro('Informe o valor.'); return; }
    if (!venc) { setErro('Informe o vencimento.'); return; }
    setSalvando(true); setErro('');
    const dados = {
      unidade_id: unidade,
      fornecedor: forn,
      categoria: cat || 'Outros',
      sub_categoria: subCat,
      valor: parseFloat(valor),
      vencimento: venc,
      status: pago ? 'pago' : 'pendente',
      vinculado_compra: vinculado,
      valor_pago: pago ? parseFloat(valorPago) || parseFloat(valor) : null,
      data_pagamento: pago ? dataPago || null : null,
    };
    const tabela = createClient().from('boletos');
    const { data, error } = await (boleto
      ? tabela.update(dados).eq('id', boleto.id)
      : tabela.insert({ id: `b-${Date.now()}`, ...dados })
    ).select('id');
    if (error || !data?.length) {
      setErro('Não consegui salvar: ' + (error?.message ?? 'seu usuário não tem permissão para alterar este boleto.'));
      setSalvando(false);
      return;
    }
    await onSalvo();
  }

  return (
    <div className="space-y-4">
      <div>
        <p className={ROTULO}>Unidade</p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2">
          {unidades.map(u => (
            <button key={u.id} onClick={() => setUnidade(u.id)} aria-pressed={unidade === u.id}
              className={`min-h-11 flex items-center gap-2 px-3 py-2 rounded-lg border-2 text-sm font-medium text-left ${unidade === u.id ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700 hover:border-amber-300'}`}>
              <Building2 size={14} className="flex-shrink-0" /> {u.nome}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className={ROTULO}>Fornecedor</p>
        <FornecedorAutocomplete value={forn} onChange={setForn}
          fornecedoresDB={fornecedoresDB} fornExtras={fornExtras} onAddFornecedor={onAddFornecedor} />
      </div>

      <div>
        <label htmlFor="bol-sub" className={ROTULO}>Subcategoria</label>
        <select id="bol-sub" value={subCat} className={CAMPO}
          onChange={e => {
            setSubCat(e.target.value);
            setCat(categorias.find(c => c.subs.includes(e.target.value))?.nome ?? '');
          }}>
          <option value="">Selecione a subcategoria…</option>
          {subCat && !subConhecida && <option value={subCat}>{subCat}</option>}
          {categorias.map(c => (
            <optgroup key={c.nome} label={c.nome}>
              {c.subs.map(sub => <option key={sub} value={sub}>{sub}</option>)}
            </optgroup>
          ))}
        </select>
        {cat && <p className="text-sm text-gray-600 mt-1.5">Categoria: <strong>{cat}</strong></p>}
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-4">
        <div>
          <label htmlFor="bol-valor" className={ROTULO}>Valor (R$)</label>
          <input id="bol-valor" type="number" inputMode="decimal" placeholder="0,00" min={0} step="0.01" value={valor}
            onChange={e => setValor(e.target.value)} className={CAMPO} />
        </div>
        <div>
          <label htmlFor="bol-venc" className={ROTULO}>Vencimento</label>
          <input id="bol-venc" type="date" value={venc} onChange={e => setVenc(e.target.value)} className={CAMPO} />
        </div>
      </div>

      <div>
        <p className={ROTULO}>Já foi pago?</p>
        <div className="grid grid-cols-2 gap-2">
          {[{ v: false, t: 'Ainda não' }, { v: true, t: 'Sim, já foi pago' }].map(o => (
            <button key={o.t} onClick={() => setPago(o.v)} aria-pressed={pago === o.v}
              className={`min-h-11 px-3 py-2 rounded-lg border-2 text-sm font-medium ${pago === o.v ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700'}`}>
              {o.t}
            </button>
          ))}
        </div>
      </div>

      {pago && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-4">
          <div>
            <label htmlFor="bol-pago" className={ROTULO}>Valor pago (R$)</label>
            <input id="bol-pago" type="number" inputMode="decimal" placeholder={valor || '0,00'} min={0} step="0.01" value={valorPago}
              onChange={e => setValorPago(e.target.value)} className={CAMPO} />
            {Math.abs(diferenca) >= 0.01 && (
              <p className={`text-sm mt-1 font-medium ${diferenca > 0 ? 'text-red-600' : 'text-green-700'}`}>
                {diferenca > 0 ? 'Juros/multa' : 'Desconto'}: {formatCurrency(Math.abs(diferenca))}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="bol-dtpago" className={ROTULO}>Data do pagamento</label>
            <input id="bol-dtpago" type="date" value={dataPago} onChange={e => setDataPago(e.target.value)} className={CAMPO} />
          </div>
        </div>
      )}

      <label className="min-h-11 flex items-center gap-3 text-sm text-gray-700">
        <input type="checkbox" className="w-5 h-5 accent-amber-600 flex-shrink-0" checked={vinculado} onChange={e => setVinculado(e.target.checked)} />
        <span><Link2 size={14} className="inline text-purple-600 mr-1" />É de uma compra de insumo já lançada em Compras</span>
      </label>

      {erro && <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>}

      <div className="flex gap-3 pt-1">
        <button onClick={onCancelar} className="flex-1 min-h-12 text-sm font-medium text-gray-700 border border-gray-300 rounded-xl hover:bg-gray-50">Cancelar</button>
        <button onClick={salvar} disabled={salvando} className="flex-1 min-h-12 text-sm font-semibold text-white rounded-xl disabled:opacity-60" style={{ backgroundColor: '#D97706' }}>
          {salvando ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </div>
  );
}
