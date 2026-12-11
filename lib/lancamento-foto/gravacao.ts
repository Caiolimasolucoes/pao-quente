// Conferência com o banco (duplicados e boletos/notas já lançados) e gravação de cada lançamento.
import { createClient } from '@/lib/supabase/client';
import type { FormaPagamento } from '@/contexts/FormasPagamentoContext';
import {
  CATEGORIA_INSUMOS, arred, mesmoFornecedor, novoId,
  type BoletoLanc, type LancBoleto, type LancCompra, type Lancamento,
} from './conferencia';

export interface AvisoBanco {
  textos: string[];
  duplicado: boolean;
}

interface BoletoBanco {
  id: string;
  fornecedor: string | null;
  fornecedor_cnpj: string | null;
  valor: number;
  vencimento: string;
  status: string | null;
  codigo_barras: string | null;
  nota_id: string | null;
  numero_nota: string | null;
  vinculado_compra: boolean | null;
}

const TOL = 0.05;

function fmtData(d: string) {
  return d ? d.split('-').reverse().join('/') : '';
}

function fmtReal(n: number) {
  return Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function descricao(b: BoletoBanco) {
  return `${b.fornecedor ?? '-'} · venc. ${fmtData(b.vencimento)} · ${fmtReal(Number(b.valor))}${b.numero_nota ? ` · NF ${b.numero_nota}` : ''}`;
}

function comoFornecedor(b: BoletoBanco) {
  return { fornecedor: b.fornecedor ?? '', cnpj: b.fornecedor_cnpj };
}

function somarDias(data: string, dias: number) {
  const d = new Date(data + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  return d.toISOString().slice(0, 10);
}

// true quando as colunas novas (patch_notas_boletos.sql) já existem no banco.
export async function esquemaPronto(): Promise<boolean> {
  const supabase = createClient();
  const [b, c] = await Promise.all([
    supabase.from('boletos').select('codigo_barras, nota_id, fornecedor_cnpj, numero_nota').limit(1),
    supabase.from('compras').select('nota_id, numero_nota, ajuste_automatico').limit(1),
  ]);
  return !b.error && !c.error;
}

function datasDoLancamento(l: Lancamento): string[] {
  if (l.tipo === 'faturamento') return [l.data];
  if (l.tipo === 'boleto') return [l.boleto.vencimento];
  return [l.data, ...l.boletos.map(b => b.vencimento)];
}

// Procura duplicados e registros já lançados que devem ser completados em vez de duplicados.
// Devolve os lançamentos com `existente` preenchido nos boletos que vão completar um registro do banco.
export async function verificarNoBanco(lancs: Lancamento[], unidadeId: string): Promise<{
  lancamentos: Lancamento[];
  avisos: Record<string, AvisoBanco>;
}> {
  const supabase = createClient();
  const pendentes = lancs.filter(l => !l.salvo);
  const avisos: Record<string, AvisoBanco> = {};
  const avisar = (id: string, texto: string, duplicado = false) => {
    const a = (avisos[id] ??= { textos: [], duplicado: false });
    a.textos.push(texto);
    if (duplicado) a.duplicado = true;
  };
  if (pendentes.length === 0) return { lancamentos: lancs, avisos };

  // Faturamento já existente no dia.
  const datasFat = [...new Set(pendentes.filter(l => l.tipo === 'faturamento').map(l => l.data).filter(Boolean))];
  if (datasFat.length) {
    const { data } = await supabase.from('faturamento_diario').select('data, valor').eq('unidade_id', unidadeId).in('data', datasFat);
    const porData = new Map((data ?? []).map(d => [d.data as string, Number(d.valor)]));
    for (const l of pendentes) {
      if (l.tipo === 'faturamento' && porData.has(l.data)) {
        avisar(l.id, `Já existe faturamento de ${fmtReal(porData.get(l.data)!)} neste dia — será substituído.`);
      }
    }
  }

  // Boletos do banco perto das datas desta leva.
  const datas = pendentes.filter(l => l.tipo !== 'faturamento').flatMap(datasDoLancamento).filter(Boolean).sort();
  let doBanco: BoletoBanco[] = [];
  if (datas.length) {
    const { data, error } = await supabase
      .from('boletos')
      .select('id, fornecedor, fornecedor_cnpj, valor, vencimento, status, codigo_barras, nota_id, numero_nota, vinculado_compra')
      .eq('unidade_id', unidadeId)
      .gte('vencimento', somarDias(datas[0], -90))
      .lte('vencimento', somarDias(datas[datas.length - 1], 120));
    if (error) throw new Error(`Não foi possível conferir os boletos já lançados: ${error.message}`);
    doBanco = (data ?? []) as BoletoBanco[];
  }

  // Códigos de barras já gravados (em qualquer unidade).
  const codigos = [...new Set(pendentes.flatMap(l =>
    l.tipo === 'boleto' ? [l.boleto.codigo] : l.tipo === 'compra' ? l.boletos.map(b => b.codigo) : [],
  ).filter(Boolean))];
  const codigosNoBanco = new Map<string, string>();
  if (codigos.length) {
    const { data } = await supabase.from('boletos').select('codigo_barras, fornecedor, vencimento').in('codigo_barras', codigos);
    for (const b of data ?? []) codigosNoBanco.set(b.codigo_barras as string, `${b.fornecedor} (venc. ${fmtData(b.vencimento as string)})`);
  }

  const usados = new Set<string>();
  const codigosNaLeva = new Map<string, string>();
  const notasNaLeva = new Map<string, string>();

  const conferirCodigo = (lancId: string, b: BoletoLanc) => {
    if (!b.codigo) return;
    if (codigosNoBanco.has(b.codigo)) avisar(lancId, `Este boleto já está lançado no sistema: ${codigosNoBanco.get(b.codigo)}.`, true);
    else if (codigosNaLeva.has(b.codigo) && codigosNaLeva.get(b.codigo) !== lancId) avisar(lancId, 'O mesmo boleto aparece em outro lançamento desta leva (foto repetida?).', true);
    else codigosNaLeva.set(b.codigo, lancId);
  };

  const resultado = lancs.map((l): Lancamento => {
    if (l.salvo || l.tipo === 'faturamento') return l;

    if (l.tipo === 'compra') {
      for (const b of l.boletos) conferirCodigo(l.id, b);

      if (l.numero_nota.length >= 3) {
        const jaLancada = doBanco.find(b => b.numero_nota === l.numero_nota && mesmoFornecedor(comoFornecedor(b), l));
        if (jaLancada) avisar(l.id, `A nota nº ${l.numero_nota} deste fornecedor já foi lançada (${descricao(jaLancada)}).`, true);
        const chave = `${l.cnpj || l.fornecedor.toLowerCase()}|${l.numero_nota}`;
        if (notasNaLeva.has(chave) && notasNaLeva.get(chave) !== l.id) avisar(l.id, 'A mesma nota aparece em outro lançamento desta leva (foto repetida?).', true);
        else notasNaLeva.set(chave, l.id);
      }
      const parecida = doBanco.find(b =>
        b.vinculado_compra && b.vencimento === l.data && Math.abs(Number(b.valor) - l.valor_total) <= TOL
        && mesmoFornecedor(comoFornecedor(b), l));
      if (parecida && !avisos[l.id]?.duplicado) {
        avisar(l.id, `Possível duplicado: já existe compra de ${descricao(parecida)}.`, true);
      }

      // Nota sem foto do boleto: procura um boleto com código já lançado sozinho, para ligar os produtos a ele.
      const temBoletoFoto = l.boletos.some(b => b.origem === 'foto');
      const boletos = l.boletos.map(b => {
        if (temBoletoFoto || b.ignorarExistente) return b;
        const candidatos = doBanco.filter(x =>
          !usados.has(x.id) && !x.nota_id && x.codigo_barras
          && Math.abs(Number(x.valor) - b.valor) <= TOL && mesmoFornecedor(comoFornecedor(x), l));
        if (candidatos.length !== 1) return { ...b, existente: null };
        const x = candidatos[0];
        usados.add(x.id);
        return {
          ...b, existente: { id: x.id, descricao: descricao(x) }, codigo: x.codigo_barras ?? '',
          vencimento: x.vencimento, status: (x.status === 'pago' ? 'pago' : 'pendente') as BoletoLanc['status'],
        };
      });
      if (boletos.some(b => b.existente)) avisar(l.id, 'O boleto desta nota já estava lançado — os produtos serão ligados a ele (sem criar boleto novo).');
      return { ...l, boletos };
    }

    // Boleto sozinho.
    const b = l.boleto;
    conferirCodigo(l.id, b);
    if (!b.codigo) {
      const igual = doBanco.find(x =>
        x.vencimento === b.vencimento && Math.abs(Number(x.valor) - b.valor) <= TOL && mesmoFornecedor(comoFornecedor(x), l));
      if (igual) avisar(l.id, `Possível duplicado: já existe boleto de ${descricao(igual)}.`, true);
    }
    if (b.ignorarExistente || avisos[l.id]?.duplicado) return { ...l, boleto: { ...b, existente: null } };

    // Completa o boleto de uma nota já lançada que ficou sem código.
    const candidatos = doBanco.filter(x =>
      !usados.has(x.id) && x.nota_id && !x.codigo_barras
      && Math.abs(Number(x.valor) - b.valor) <= TOL && mesmoFornecedor(comoFornecedor(x), l));
    const porNumero = candidatos.filter(x => x.numero_nota && l.numero_documento && l.numero_documento.includes(x.numero_nota));
    const escolhido = porNumero.length === 1 ? porNumero[0] : candidatos.length === 1 ? candidatos[0] : null;
    if (!escolhido) return { ...l, boleto: { ...b, existente: null } };
    usados.add(escolhido.id);
    avisar(l.id, 'Este boleto é de uma nota já lançada — vai completar o boleto dela (código, vencimento e status) em vez de criar outro.');
    return { ...l, boleto: { ...b, existente: { id: escolhido.id, descricao: descricao(escolhido) } } };
  });

  return { lancamentos: resultado, avisos };
}

function mensagemBanco(err: { code?: string; message: string }, contexto: string) {
  if (err.code === '23505') return `${contexto}: este boleto (mesmo código de barras) já está lançado no sistema.`;
  return `${contexto}: ${err.message}`;
}

function camposPagamento(b: BoletoLanc) {
  return b.status === 'pago'
    ? { status: 'pago', data_pagamento: b.vencimento, valor_pago: arred(b.valor) }
    : { status: 'pendente', data_pagamento: null, valor_pago: null };
}

export interface ResultadoGravacao {
  compras: number;
  boletosNovos: number;
  boletosCompletados: number;
  faturamentos: number;
}

async function desfazer(compras: string[], boletos: string[]) {
  const supabase = createClient();
  if (boletos.length) await supabase.from('boletos').delete().in('id', boletos);
  if (compras.length) await supabase.from('compras').delete().in('id', compras);
}

async function gravarCompra(l: LancCompra, unidadeId: string): Promise<ResultadoGravacao> {
  const supabase = createClient();
  const fornecedor = l.fornecedor.trim() || '-';
  const notaId = novoId('nf');
  const ehInsumo = l.categoria_boleto === CATEGORIA_INSUMOS && l.itens.length > 0;
  const comprasIds: string[] = [];
  const boletosIds: string[] = [];
  const r: ResultadoGravacao = { compras: 0, boletosNovos: 0, boletosCompletados: 0, faturamentos: 0 };

  try {
    if (ehInsumo) {
      const linhas = l.itens.map(item => {
        const id = novoId('c');
        comprasIds.push(id);
        return {
          id,
          unidade_id: unidadeId,
          data: l.data,
          produto: item.produto,
          fornecedor,
          categoria: item.categoria || 'Mercearia',
          quantidade: item.quantidade,
          unidade: item.unidade || 'UN',
          valor_unitario: item.valor_unitario,
          valor_total: arred(item.valor_total),
          nota_id: notaId,
          numero_nota: l.numero_nota || null,
          ajuste_automatico: item.ajuste,
        };
      });
      const { error } = await supabase.from('compras').insert(linhas);
      if (error) throw new Error(mensagemBanco(error, `Produtos de ${fornecedor}`));
      r.compras = linhas.length;
    }

    const novos = l.boletos.filter(b => !b.existente || b.ignorarExistente);
    if (novos.length) {
      const linhas = novos.map(b => {
        const id = novoId('b');
        boletosIds.push(id);
        return {
          id,
          unidade_id: unidadeId,
          fornecedor,
          categoria: l.categoria_boleto,
          sub_categoria: l.sub_categoria || null,
          valor: arred(b.valor),
          vencimento: b.vencimento,
          vinculado_compra: ehInsumo,
          codigo_barras: b.codigo || null,
          nota_id: notaId,
          numero_nota: l.numero_nota || null,
          fornecedor_cnpj: l.cnpj || null,
          ...camposPagamento(b),
        };
      });
      const { error } = await supabase.from('boletos').insert(linhas);
      if (error) throw new Error(mensagemBanco(error, `Boleto de ${fornecedor}`));
      r.boletosNovos = linhas.length;
    }

    for (const b of l.boletos.filter(x => x.existente && !x.ignorarExistente)) {
      const { error } = await supabase.from('boletos').update({
        nota_id: notaId,
        numero_nota: l.numero_nota || null,
        vinculado_compra: ehInsumo,
        categoria: l.categoria_boleto,
        sub_categoria: l.sub_categoria || null,
        fornecedor_cnpj: l.cnpj || null,
      }).eq('id', b.existente!.id);
      if (error) throw new Error(mensagemBanco(error, `Ligar boleto já lançado de ${fornecedor}`));
      r.boletosCompletados++;
    }
    return r;
  } catch (err) {
    await desfazer(comprasIds, boletosIds);
    throw err;
  }
}

async function gravarBoleto(l: LancBoleto, unidadeId: string): Promise<ResultadoGravacao> {
  const supabase = createClient();
  const fornecedor = l.fornecedor.trim() || '-';
  const b = l.boleto;
  const r: ResultadoGravacao = { compras: 0, boletosNovos: 0, boletosCompletados: 0, faturamentos: 0 };

  if (b.existente && !b.ignorarExistente) {
    const { error } = await supabase.from('boletos').update({
      codigo_barras: b.codigo || null,
      valor: arred(b.valor),
      vencimento: b.vencimento,
      fornecedor_cnpj: l.cnpj || null,
      ...camposPagamento(b),
    }).eq('id', b.existente.id);
    if (error) throw new Error(mensagemBanco(error, `Boleto de ${fornecedor}`));
    r.boletosCompletados = 1;
    return r;
  }

  const { error } = await supabase.from('boletos').insert({
    id: novoId('b'),
    unidade_id: unidadeId,
    fornecedor,
    categoria: l.categoria_boleto,
    sub_categoria: l.sub_categoria || null,
    valor: arred(b.valor),
    vencimento: b.vencimento,
    vinculado_compra: false,
    codigo_barras: b.codigo || null,
    nota_id: null,
    numero_nota: l.numero_documento || null,
    fornecedor_cnpj: l.cnpj || null,
    ...camposPagamento(b),
  });
  if (error) throw new Error(mensagemBanco(error, `Boleto de ${fornecedor}`));
  r.boletosNovos = 1;
  return r;
}

export async function gravarLancamento(l: Lancamento, unidadeId: string): Promise<ResultadoGravacao> {
  if (l.tipo === 'faturamento') {
    const { error } = await createClient().from('faturamento_diario').upsert({
      id: `fat-${unidadeId}-${l.data}`,
      unidade_id: unidadeId,
      data: l.data,
      valor: arred(l.valor),
      meios: l.meios,
    }, { onConflict: 'unidade_id,data' });
    if (error) throw new Error(`Faturamento ${fmtData(l.data)}: ${error.message}`);
    return { compras: 0, boletosNovos: 0, boletosCompletados: 0, faturamentos: 1 };
  }
  if (l.tipo === 'compra') return gravarCompra(l, unidadeId);
  return gravarBoleto(l, unidadeId);
}

export async function recalcularMeiosMes(unidadeId: string, data: string, formas: FormaPagamento[]) {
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
