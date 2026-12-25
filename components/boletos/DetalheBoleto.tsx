'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Barcode, Camera, CheckCircle2, ChevronRight, Copy, Package, Pencil, Trash2 } from 'lucide-react';
import StatusBadge from '@/components/ui/StatusBadge';
import { formatarCodigo } from '@/lib/lancamento-foto/codigo-boleto';
import { createClient } from '@/lib/supabase/client';
import { dataLancamento, situacao, textoPrazo, type Boleto } from '@/lib/boletos';
import { formatCurrency, formatDate } from '@/lib/utils';

interface Produto {
  id: string;
  produto: string;
  quantidade: number | null;
  unidade: string | null;
  valor_unitario: number | null;
  valor_total: number;
  categoria: string | null;
  ajuste_automatico?: string | null;
  numero_nota?: string | null;
  data: string;
}

async function buscarProdutos(b: Boleto): Promise<{ produtos: Produto[]; erro: string | null }> {
  if (!b.nota_id && !(b.vinculado_compra && b.vencimento && b.fornecedor)) return { produtos: [], erro: null };
  const compras = createClient().from('compras').select('*');
  const { data, error } = await (b.nota_id
    ? compras.eq('nota_id', b.nota_id)
    : compras.eq('unidade_id', b.unidade_id).eq('fornecedor', b.fornecedor).eq('data', b.vencimento)
  ).order('produto');
  return { produtos: (data ?? []) as Produto[], erro: error?.message ?? null };
}

function Campo({ nome, children, destaque = '' }: { nome: string; children: React.ReactNode; destaque?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-gray-500">{nome}</dt>
      <dd className={`text-base font-semibold break-words ${destaque || 'text-gray-900'}`}>{children}</dd>
    </div>
  );
}

function CodigoBarras({ codigo }: { codigo: string }) {
  const [copiado, setCopiado] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(codigo);
    } catch {
      ref.current?.select();
      document.execCommand?.('copy');
    }
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2000);
  }

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-bold text-gray-700 flex items-center gap-2"><Barcode size={18} /> Código de barras</h3>
      <textarea ref={ref} readOnly rows={2} value={formatarCodigo(codigo)} onFocus={e => e.currentTarget.select()}
        aria-label="Código de barras"
        className="w-full resize-none font-mono text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-gray-800" />
      <button onClick={copiar} className="w-full sm:w-auto min-h-11 flex items-center justify-center gap-2 text-sm font-semibold text-gray-800 border border-gray-300 hover:bg-gray-50 px-4 rounded-lg">
        <Copy size={16} /> {copiado ? 'Copiado!' : 'Copiar código para pagar'}
      </button>
    </section>
  );
}

/** Ficha completa do boleto. Montar com `key={boleto.id}` para recarregar ao trocar de boleto. */
export default function DetalheBoleto({ boleto: b, parcelas, unidade, hoje, podeLancarFoto, onPagar, onEditar, onExcluir, onAbrir }: {
  boleto: Boleto;
  /** Todos os boletos da mesma nota, inclusive este. */
  parcelas: Boleto[];
  unidade: string;
  hoje: string;
  podeLancarFoto: boolean;
  onPagar: () => void;
  onEditar: () => void;
  onExcluir: () => void;
  onAbrir: (id: string) => void;
}) {
  const [detalhe, setDetalhe] = useState<{ produtos: Produto[]; erro: string | null } | null>(null);

  useEffect(() => {
    let valido = true;
    buscarProdutos(b).then(d => { if (valido) setDetalhe(d); });
    return () => { valido = false; };
    // Só depende de quais produtos buscar, não do objeto inteiro
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, b.nota_id, b.vinculado_compra, b.fornecedor, b.vencimento, b.unidade_id]);

  const sit = situacao(b, hoje);
  const lancado = dataLancamento(b);
  const pago = sit === 'pago';
  const diferenca = b.valor_pago != null ? Number(b.valor_pago) - Number(b.valor) : 0;
  const produtos = detalhe?.produtos ?? [];
  const numeroNota = b.numero_nota || produtos.find(p => p.numero_nota)?.numero_nota;

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <p className="text-lg font-bold text-gray-900 break-words">{b.fornecedor || 'Sem fornecedor'}</p>
        <p className="text-3xl font-bold text-gray-900 tabular-nums">{formatCurrency(Number(b.valor))}</p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <StatusBadge status={sit} />
          {!pago && (
            <span className={`text-sm font-semibold ${sit === 'vencido' ? 'text-red-600' : 'text-amber-700'}`}>
              {textoPrazo(b.vencimento, hoje)}
            </span>
          )}
        </div>
      </div>

      {!pago && (
        <button onClick={onPagar} className="w-full min-h-12 flex items-center justify-center gap-2 text-base font-semibold text-white bg-green-600 hover:bg-green-700 rounded-xl">
          <CheckCircle2 size={20} /> Marcar como pago
        </button>
      )}

      <dl className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-x-4 gap-y-3 bg-gray-50 border border-gray-200 rounded-xl p-4">
        <Campo nome="Vencimento" destaque={sit === 'vencido' ? 'text-red-600' : ''}>{b.vencimento ? formatDate(b.vencimento) : 'Não informado'}</Campo>
        <Campo nome="Lançado em">{lancado ? formatDate(lancado) : 'Não informado'}</Campo>
        <Campo nome="Categoria">{b.categoria || 'Não informada'}</Campo>
        <Campo nome="Subcategoria">{b.sub_categoria || 'Não informada'}</Campo>
        <Campo nome="Unidade">{unidade}</Campo>
        <Campo nome="Nota fiscal">{numeroNota ? `Nº ${numeroNota}` : 'Sem número'}</Campo>
        <Campo nome="Valor pago">{b.valor_pago != null ? formatCurrency(Number(b.valor_pago)) : pago ? 'Não informado' : 'Ainda não pago'}</Campo>
        {pago && <Campo nome="Pago em">{b.data_pagamento ? formatDate(b.data_pagamento) : 'Não informado'}</Campo>}
        {Math.abs(diferenca) >= 0.01 && (
          <Campo nome={diferenca > 0 ? 'Juros / multa' : 'Desconto'} destaque={diferenca > 0 ? 'text-red-600' : 'text-green-700'}>
            {formatCurrency(Math.abs(diferenca))}
          </Campo>
        )}
      </dl>

      <section className="space-y-2">
        <h3 className="text-sm font-bold text-gray-700 flex items-center gap-2">
          <Package size={18} /> O que foi comprado
          {produtos.length > 0 && <span className="font-normal text-gray-500">({produtos.length})</span>}
        </h3>
        {!detalhe ? (
          <p className="text-sm text-gray-500">Carregando produtos…</p>
        ) : detalhe.erro ? (
          <p className="text-sm text-red-600">Não consegui carregar os produtos: {detalhe.erro}</p>
        ) : produtos.length === 0 ? (
          <div className="text-sm text-gray-600 bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-2">
            <p>Este boleto não tem produtos ligados a ele. Isso acontece quando só o boleto foi lançado, sem a nota da compra.</p>
            {podeLancarFoto && !pago && (
              <Link href="/dashboard/lancamento-fotos" className="min-h-11 inline-flex items-center gap-2 font-semibold text-amber-800 underline">
                <Camera size={16} /> Lançar a foto da nota
              </Link>
            )}
          </div>
        ) : (
          <ul className="border border-gray-200 rounded-xl divide-y divide-gray-100">
            {produtos.map(p => (
              <li key={p.id} className="px-4 py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="text-sm font-semibold text-gray-900 break-words">{p.produto}</p>
                  <p className="text-xs text-gray-500">
                    {p.quantidade != null && `${Number(p.quantidade).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${p.unidade ?? ''}`}
                    {p.valor_unitario != null && ` × ${formatCurrency(Number(p.valor_unitario))}`}
                    {p.categoria && ` · ${p.categoria}`}
                  </p>
                  {p.ajuste_automatico && <p className="text-xs font-semibold text-red-600">Ajustado: {p.ajuste_automatico}</p>}
                </div>
                <p className="text-sm font-bold text-gray-900 tabular-nums">{formatCurrency(Number(p.valor_total))}</p>
              </li>
            ))}
            <li className="px-4 py-3 flex justify-between gap-4 bg-gray-50 rounded-b-xl text-sm font-bold text-gray-900">
              <span>Total da compra</span>
              <span className="tabular-nums">{formatCurrency(produtos.reduce((s, p) => s + Number(p.valor_total || 0), 0))}</span>
            </li>
          </ul>
        )}
      </section>

      {parcelas.length > 1 && (
        <section className="space-y-2">
          <h3 className="text-sm font-bold text-gray-700">Esta compra tem {parcelas.length} boletos</h3>
          <ul className="border border-gray-200 rounded-xl divide-y divide-gray-100 overflow-hidden">
            {parcelas.map(p => (
              <li key={p.id}>
                <button onClick={() => onAbrir(p.id)} disabled={p.id === b.id}
                  className={`w-full min-h-12 px-4 py-2 flex items-center gap-3 text-left text-sm ${p.id === b.id ? 'bg-amber-50' : 'hover:bg-gray-50'}`}>
                  <span className="flex-1 text-gray-800">
                    {p.vencimento ? formatDate(p.vencimento) : 'Sem data'}{p.id === b.id && ' (este)'}
                  </span>
                  <span className="font-semibold tabular-nums text-gray-900">{formatCurrency(Number(p.valor))}</span>
                  <StatusBadge status={situacao(p, hoje)} />
                  {p.id !== b.id && <ChevronRight size={16} className="text-gray-400 flex-shrink-0" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {b.codigo_barras && <CodigoBarras codigo={b.codigo_barras} />}

      <div className="grid grid-cols-2 gap-3 pt-1">
        <button onClick={onEditar} className="min-h-11 flex items-center justify-center gap-2 text-sm font-semibold text-gray-800 border border-gray-300 hover:bg-gray-50 rounded-xl">
          <Pencil size={16} /> Editar
        </button>
        <button onClick={onExcluir} className="min-h-11 flex items-center justify-center gap-2 text-sm font-semibold text-red-700 border border-red-200 hover:bg-red-50 rounded-xl">
          <Trash2 size={16} /> Excluir
        </button>
      </div>
    </div>
  );
}
