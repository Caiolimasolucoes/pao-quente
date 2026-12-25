'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { somar, type Boleto } from '@/lib/boletos';
import { formatCurrency, formatDate, hojeISO } from '@/lib/utils';

const CAMPO = 'w-full min-h-11 px-3 py-2 text-base sm:text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';
const ROTULO = 'block text-sm font-medium text-gray-700 mb-1.5';

/** Registra o pagamento de um ou de vários boletos. */
export default function FormPagamento({ boletos, onPago, onCancelar }: {
  boletos: Boleto[];
  onPago: () => Promise<void>;
  onCancelar: () => void;
}) {
  const unico = boletos.length === 1 ? boletos[0] : null;
  const [valor, setValor]         = useState(unico ? String(unico.valor) : '');
  const [data, setData]           = useState(hojeISO());
  const [noVencimento, setNoVenc] = useState(!unico);
  const [salvando, setSalvando]   = useState(false);
  const [erro, setErro]           = useState('');

  const diferenca = unico && valor ? parseFloat(valor) - Number(unico.valor) : 0;

  async function confirmar() {
    if (unico && !(parseFloat(valor) > 0)) { setErro('Informe o valor pago.'); return; }
    if (!noVencimento && !data) { setErro('Informe a data do pagamento.'); return; }
    setSalvando(true); setErro('');
    const supabase = createClient();
    const respostas = await Promise.all(boletos.map(b => supabase.from('boletos').update({
      status: 'pago',
      data_pagamento: noVencimento ? b.vencimento ?? hojeISO() : data,
      valor_pago: unico ? parseFloat(valor) : Number(b.valor),
    }).eq('id', b.id).select('id')));
    const falhas = boletos.filter((_, i) => respostas[i].error || !respostas[i].data?.length);
    if (falhas.length) {
      const motivo = respostas.find(r => r.error)?.error?.message ?? 'seu usuário não tem permissão para alterar.';
      setErro(`Não consegui marcar ${falhas.length === 1 ? falhas[0].fornecedor : `${falhas.length} boletos`}: ${motivo} Tente de novo.`);
      setSalvando(false);
      return;
    }
    await onPago();
  }

  return (
    <div className="space-y-4">
      {unico ? (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
          <p className="text-base font-bold text-gray-900 break-words">{unico.fornecedor}</p>
          <p className="text-sm text-gray-600">
            {formatCurrency(Number(unico.valor))}{unico.vencimento && ` · vencimento ${formatDate(unico.vencimento)}`}
          </p>
        </div>
      ) : (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
          <p className="text-base font-bold text-gray-900">{boletos.length} boletos, {formatCurrency(somar(boletos))}</p>
          <ul className="mt-2 max-h-40 overflow-y-auto text-sm text-gray-600 space-y-1">
            {boletos.map(b => (
              <li key={b.id} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">{b.vencimento && `${formatDate(b.vencimento).slice(0, 5)} · `}{b.fornecedor}</span>
                <span className="tabular-nums flex-shrink-0">{formatCurrency(Number(b.valor))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {unico && (
        <div>
          <label htmlFor="pg-valor" className={ROTULO}>Valor pago (R$)</label>
          <input id="pg-valor" type="number" inputMode="decimal" min={0} step="0.01" value={valor} onChange={e => setValor(e.target.value)} className={CAMPO} />
          {Math.abs(diferenca) >= 0.01 ? (
            <p className={`text-sm mt-1 font-medium ${diferenca > 0 ? 'text-red-600' : 'text-green-700'}`}>
              {diferenca > 0 ? 'Juros/multa' : 'Desconto'}: {formatCurrency(Math.abs(diferenca))}
            </p>
          ) : <p className="text-sm text-gray-500 mt-1">Se pagou o valor certo, deixe como está.</p>}
        </div>
      )}

      <div>
        <p className={ROTULO}>Quando foi pago?</p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2 mb-2">
          {[{ v: true, t: unico ? 'No dia do vencimento' : 'Cada um no seu vencimento' }, { v: false, t: 'Em outra data' }].map(o => (
            <button key={o.t} onClick={() => setNoVenc(o.v)} aria-pressed={noVencimento === o.v}
              className={`min-h-11 px-3 py-2 rounded-lg border-2 text-sm font-medium ${noVencimento === o.v ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700'}`}>
              {o.t}
            </button>
          ))}
        </div>
        {!noVencimento && <input aria-label="Data do pagamento" type="date" value={data} onChange={e => setData(e.target.value)} className={CAMPO} />}
      </div>

      {erro && <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>}

      <div className="flex gap-3 pt-1">
        <button onClick={onCancelar} className="flex-1 min-h-12 text-sm font-medium text-gray-700 border border-gray-300 rounded-xl hover:bg-gray-50">Cancelar</button>
        <button onClick={confirmar} disabled={salvando} className="flex-1 min-h-12 text-sm font-semibold text-white bg-green-600 hover:bg-green-700 rounded-xl disabled:opacity-60">
          {salvando ? 'Salvando…' : 'Confirmar'}
        </button>
      </div>
    </div>
  );
}
