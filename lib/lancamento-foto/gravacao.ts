// Conferência com o banco (duplicados e boletos/notas já lançados) e gravação de cada lançamento.
import { createClient } from '@/lib/supabase/client';
import type { FormaPagamento } from '@/contexts/FormasPagamentoContext';
import {
  CATEGORIA_INSUMOS, arred, ehPropriaPadaria, itensNaoRepetidos, mesmoFornecedor, novoId, numerosDaNota, soDigitos,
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

interface CompraBanco {
  nota_id: string | null;
  fornecedor: string | null;
  numero_nota: string | null;
  produto: string | null;
  quantidade: number | null;
  valor_total: number;
}

// O número da nota aparece no "nº do documento" do boleto (ex.: nota 774038 → documento 774038-1).
function numeroBate(numeroBoleto: string | null, numeros: string[]) {
  const doc = soDigitos(numeroBoleto);
  return doc.length >= 3 && numeros.some(n => n.length >= 3 && (doc.includes(n) || n.includes(doc)));
}

// Entre boletos de mesmo valor, fica o do mesmo vencimento (ou o mais próximo).
function maisProximo(cands: BoletoBanco[], vencimento: string): BoletoBanco | null {
  if (cands.length <= 1) return cands[0] ?? null;
  const dias = (d: string) => Math.abs(new Date(d + 'T12:00:00').getTime() - new Date((vencimento || d) + 'T12:00:00').getTime());
  return [...cands].sort((a, b) => dias(a.vencimento) - dias(b.vencimento))[0];
}

function diasEntre(de: string, ate: string) {
  const a = new Date(de + 'T12:00:00').getTime();
  const b = new Date(ate + 'T12:00:00').getTime();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86_400_000) : 0;
}

// Boleto de uma nota vence entre poucos dias antes e ~45 dias depois da emissão
// (evita ligar a nota a um boleto de mesmo valor de outra compra, de outra semana).
function vencePerto(dataNota: string, vencimento: string) {
  if (!dataNota || !vencimento) return true;
  const d = diasEntre(dataNota, vencimento);
  return d >= -5 && d <= 45;
}

function boletoDoBanco(x: BoletoBanco): BoletoLanc {
  return {
    id: novoId('bl'), fotoId: null, origem: 'duplicata', codigo: x.codigo_barras ?? '', valor: Number(x.valor),
    vencimento: x.vencimento, status: x.status === 'pago' ? 'pago' : 'pendente', ajuste: null,
    existente: { id: x.id, descricao: descricao(x) },
  };
}

function prefixoComum(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

// Desfaz a marca de "folha de nota já lançada" para conferir de novo do zero.
function restaurarComplemento(l: LancCompra): LancCompra {
  if (!l.complementoDe) return l;
  return {
    ...l,
    itens: [...l.itens, ...l.complementoDe.itensRemovidos],
    boletos: [...l.boletos.map(b => ({ ...b, existente: null })), ...l.complementoDe.boletosRemovidos],
    complementoDe: null,
  };
}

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
  const codigosNoBanco = new Map<string, { id: string; notaId: string | null; texto: string }>();
  if (codigos.length) {
    const { data } = await supabase.from('boletos').select('id, nota_id, codigo_barras, fornecedor, vencimento').in('codigo_barras', codigos);
    for (const b of data ?? []) {
      codigosNoBanco.set(b.codigo_barras as string, {
        id: b.id as string, notaId: (b.nota_id as string | null) ?? null,
        texto: `${b.fornecedor} (venc. ${fmtData(b.vencimento as string)})`,
      });
    }
  }

  // Fornecedor em branco (foi lido como a própria padaria): procura boletos anteriores do mesmo beneficiário,
  // reconhecido pelo começo do código de barras (banco, agência e conta do fornecedor).
  const sugestoes = new Map<string, { fornecedor: string; cnpj: string }>();
  for (const l of pendentes) {
    if (l.tipo === 'faturamento' || l.fornecedor.trim()) continue;
    const codigo = (l.tipo === 'boleto' ? [l.boleto] : l.boletos).map(b => b.codigo).find(c => c && c.length === 47);
    if (!codigo) continue;
    const { data } = await supabase.from('boletos').select('fornecedor, fornecedor_cnpj, codigo_barras')
      .like('codigo_barras', `${codigo.slice(0, 17)}%`).limit(200);
    const linhas = ((data ?? []) as { fornecedor: string | null; fornecedor_cnpj: string | null; codigo_barras: string }[])
      .filter(x => x.fornecedor && x.fornecedor !== '-' && !ehPropriaPadaria(x.fornecedor, x.fornecedor_cnpj));
    if (!linhas.length) continue;
    const maior = Math.max(...linhas.map(x => prefixoComum(x.codigo_barras, codigo)));
    const melhores = linhas.filter(x => prefixoComum(x.codigo_barras, codigo) === maior);
    const base = melhores.find(x => x.fornecedor_cnpj) ?? melhores[0];
    const todos = { fornecedor: base.fornecedor!, cnpj: base.fornecedor_cnpj };
    if (melhores.every(x => mesmoFornecedor({ fornecedor: x.fornecedor!, cnpj: x.fornecedor_cnpj }, todos))) {
      sugestoes.set(l.id, { fornecedor: base.fornecedor!, cnpj: base.fornecedor_cnpj ?? '' });
    }
  }

  // Notas já lançadas com o mesmo número (procura nos produtos, que guardam o número de cada nota).
  const numerosLeva = [...new Set(pendentes.flatMap(l => (l.tipo === 'compra' ? numerosDaNota(l) : [])))];
  const comprasPorNota = new Map<string, CompraBanco[]>();
  const boletosPorNota = new Map<string, BoletoBanco[]>();
  if (numerosLeva.length) {
    const { data, error } = await supabase
      .from('compras')
      .select('nota_id, fornecedor, numero_nota, produto, quantidade, valor_total')
      .eq('unidade_id', unidadeId)
      .in('numero_nota', numerosLeva);
    if (error) throw new Error(`Não foi possível conferir as notas já lançadas: ${error.message}`);
    for (const c of (data ?? []) as CompraBanco[]) {
      if (!c.nota_id) continue;
      comprasPorNota.set(c.nota_id, [...(comprasPorNota.get(c.nota_id) ?? []), c]);
    }
    const ids = [...comprasPorNota.keys()];
    if (ids.length) {
      const { data: bs } = await supabase
        .from('boletos')
        .select('id, fornecedor, fornecedor_cnpj, valor, vencimento, status, codigo_barras, nota_id, numero_nota, vinculado_compra')
        .in('nota_id', ids);
      for (const b of (bs ?? []) as BoletoBanco[]) boletosPorNota.set(b.nota_id!, [...(boletosPorNota.get(b.nota_id!) ?? []), b]);
    }
  }

  // Nota já lançada (mesmo fornecedor e um dos números desta nota), a que tem mais produtos.
  const notaNoBanco = (l: LancCompra) => {
    const nums = numerosDaNota(l);
    let melhor: { notaId: string; itens: CompraBanco[]; boletos: BoletoBanco[] } | null = null;
    for (const [notaId, itens] of comprasPorNota) {
      if (!itens.some(i => i.numero_nota && nums.includes(i.numero_nota))) continue;
      const boletos = boletosPorNota.get(notaId) ?? [];
      const mesmo = boletos.some(b => mesmoFornecedor(comoFornecedor(b), l))
        || itens.some(i => mesmoFornecedor({ fornecedor: i.fornecedor ?? '' }, { fornecedor: l.fornecedor }));
      if (mesmo && (!melhor || itens.length > melhor.itens.length)) melhor = { notaId, itens, boletos };
    }
    return melhor;
  };

  const usados = new Set<string>();
  const codigosNaLeva = new Map<string, string>();
  const notasNaLeva = new Map<string, string>();

  const conferirCodigo = (lancId: string, b: BoletoLanc) => {
    if (!b.codigo) return;
    if (codigosNoBanco.has(b.codigo) && !b.existente) avisar(lancId, `Este boleto já está lançado no sistema: ${codigosNoBanco.get(b.codigo)!.texto}.`, true);
    else if (codigosNaLeva.has(b.codigo) && codigosNaLeva.get(b.codigo) !== lancId) avisar(lancId, 'O mesmo boleto aparece em outro lançamento desta leva (foto repetida?).', true);
    else codigosNaLeva.set(b.codigo, lancId);
  };

  const preparados = lancs.map((x): Lancamento => {
    if (x.salvo || x.tipo === 'faturamento') return x;
    const sug = sugestoes.get(x.id);
    const comFornecedor = sug && !x.fornecedor.trim() ? { ...x, fornecedor: sug.fornecedor, cnpj: x.cnpj || sug.cnpj } : x;
    if (sug && !x.fornecedor.trim()) {
      avisar(x.id, `Fornecedor preenchido pelo código do boleto: ${sug.fornecedor} (mesmo beneficiário de boletos já lançados) — confira.`);
    }
    return comFornecedor.tipo === 'compra' ? restaurarComplemento(comFornecedor) : comFornecedor;
  });

  const resultado = preparados.map((l): Lancamento => {
    if (l.salvo || l.tipo === 'faturamento') return l;

    if (l.tipo === 'compra') {
      const nums = numerosDaNota(l);

      // Nota com este número já está no sistema: se esta foto traz produtos que ainda não estão lá,
      // é outra folha da mesma nota — os produtos novos entram nela, sem boleto novo.
      const noBanco = nums.length ? notaNoBanco(l) : null;
      if (noBanco) {
        const novos = itensNaoRepetidos(l.itens, noBanco.itens);
        const desc = noBanco.boletos[0] ? descricao(noBanco.boletos[0]) : `${l.fornecedor} · NF ${nums.join('/')}`;
        if (l.itens.length === 0 || novos.length === 0) {
          avisar(l.id, `A nota nº ${nums.join('/')} deste fornecedor já foi lançada com estes produtos (${desc}).`, true);
          return l;
        }
        const ficam: BoletoLanc[] = [];
        const saem: BoletoLanc[] = [];
        for (const b of l.boletos) {
          if (b.origem !== 'foto' || (b.codigo && codigosNoBanco.has(b.codigo))) { saem.push(b); continue; }
          const semCodigo = noBanco.boletos.find(x =>
            !usados.has(x.id) && !x.codigo_barras && Math.abs(Number(x.valor) - b.valor) <= TOL);
          if (semCodigo) usados.add(semCodigo.id);
          ficam.push(semCodigo ? { ...b, existente: { id: semCodigo.id, descricao: descricao(semCodigo) } } : b);
        }
        for (const b of ficam) if (!b.existente) conferirCodigo(l.id, b);
        const somaBoletos = noBanco.boletos.reduce((s, x) => s + Number(x.valor), 0) + ficam.filter(b => !b.existente).reduce((s, b) => s + b.valor, 0);
        const somaProdutos = noBanco.itens.reduce((s, x) => s + Number(x.valor_total), 0) + novos.reduce((s, i) => s + i.valor_total, 0);
        const removidosItens = itensNaoRepetidos(l.itens, novos);
        avisar(l.id, `A nota nº ${nums.join('/')} já está no sistema com ${noBanco.itens.length} produtos (${desc}). Esta foto é outra folha: ${novos.length} produto${novos.length > 1 ? 's' : ''} novo${novos.length > 1 ? 's' : ''} ${novos.length > 1 ? 'serão acrescentados' : 'será acrescentado'} na mesma nota, sem criar boleto novo.`
          + (removidosItens.length ? ` ${removidosItens.length} produto${removidosItens.length > 1 ? 's' : ''} desta foto já estava${removidosItens.length > 1 ? 'm' : ''} lançado${removidosItens.length > 1 ? 's' : ''} e ficou de fora.` : ''));
        if (Math.abs(somaBoletos - somaProdutos) > TOL) {
          avisar(l.id, `Depois de juntar, os produtos da nota somam ${fmtReal(somaProdutos)} e os boletos ${fmtReal(somaBoletos)} — confira o valor do boleto em Gestão de Boletos.`);
        }
        return {
          ...l,
          itens: novos,
          boletos: ficam,
          complementoDe: { notaId: noBanco.notaId, descricao: desc, itensRemovidos: removidosItens, boletosRemovidos: saem },
        };
      }

      // Boleto da foto que já foi lançado sozinho antes (sem nota): liga a nota a ele em vez de bloquear.
      let boletos = l.boletos.map(b => {
        const db = b.origem === 'foto' && b.codigo ? codigosNoBanco.get(b.codigo) : undefined;
        if (!db || db.notaId || usados.has(db.id) || b.ignorarExistente) return b;
        usados.add(db.id);
        return { ...b, existente: { id: db.id, descricao: db.texto } };
      });
      for (const b of boletos) conferirCodigo(l.id, b);

      if (nums.length) {
        // Nota sem produtos (fora de insumos): confere pelo número gravado no boleto.
        const jaLancada = doBanco.find(b => b.numero_nota && b.numero_nota.split('/').some(n => nums.includes(n)) && mesmoFornecedor(comoFornecedor(b), l));
        if (jaLancada) avisar(l.id, `A nota nº ${nums.join('/')} deste fornecedor já foi lançada (${descricao(jaLancada)}).`, true);
        for (const n of nums) {
          const chave = `${l.cnpj || l.fornecedor.toLowerCase()}|${n}`;
          if (notasNaLeva.has(chave) && notasNaLeva.get(chave) !== l.id) avisar(l.id, 'A mesma nota aparece em outro lançamento desta leva (foto repetida?).', true);
          else notasNaLeva.set(chave, l.id);
        }
      }
      const parecida = doBanco.find(b =>
        b.vinculado_compra && b.vencimento === l.data && Math.abs(Number(b.valor) - l.valor_total) <= TOL
        && mesmoFornecedor(comoFornecedor(b), l));
      if (parecida && !avisos[l.id]?.duplicado) {
        avisar(l.id, `Possível duplicado: já existe compra de ${descricao(parecida)}.`, true);
      }

      // Parcelas sem foto do boleto: procura boletos com código já lançados sozinhos (em outro dia) para ligar.
      const livre = (x: BoletoBanco) => !usados.has(x.id) && !x.nota_id && !!x.codigo_barras
        && mesmoFornecedor(comoFornecedor(x), l) && vencePerto(l.data, x.vencimento);
      const semFoto = boletos.filter(b => b.origem !== 'foto' && !b.existente && !b.ignorarExistente);
      if (semFoto.length === 1 && semFoto[0].origem === 'a_vista' && nums.length) {
        // Nota sem quadro de parcelas, mas as parcelas dela já foram lançadas como boletos (pelo nº do documento).
        const parcelas = doBanco.filter(x => livre(x) && numeroBate(x.numero_nota, nums));
        const soma = parcelas.reduce((t, x) => t + Number(x.valor), 0);
        if (parcelas.length > 0 && Math.abs(soma - l.valor_total) <= TOL) {
          parcelas.forEach(x => usados.add(x.id));
          boletos = [...boletos.filter(b => b !== semFoto[0]), ...parcelas.map(boletoDoBanco)];
        }
      }
      boletos = boletos.map(b => {
        if (b.origem === 'foto' || b.existente || b.ignorarExistente) return b;
        const cands = doBanco.filter(x => livre(x) && Math.abs(Number(x.valor) - b.valor) <= TOL);
        const doNumero = cands.filter(x => numeroBate(x.numero_nota, nums));
        // Só pelo valor: a parcela precisa vencer perto da data impressa na nota.
        const soValor = cands.filter(x => b.origem !== 'duplicata' || Math.abs(diasEntre(b.vencimento, x.vencimento)) <= 10);
        const x = maisProximo(doNumero.length ? doNumero : soValor, b.vencimento);
        if (!x) return { ...b, existente: null };
        usados.add(x.id);
        return boletoDoBanco(x);
      });
      if (boletos.some(b => b.existente)) avisar(l.id, 'Boleto desta nota já estava lançado — os produtos serão ligados a ele (sem criar boleto novo).');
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
      && Math.abs(Number(x.valor) - b.valor) <= TOL && mesmoFornecedor(comoFornecedor(x), l)
      && vencePerto(x.vencimento, b.vencimento));
    const numeroDaNota = (x: BoletoBanco) => numeroBate(l.numero_documento, (x.numero_nota ?? '').split('/'));
    const porNumero = candidatos.filter(numeroDaNota);
    const escolhido = maisProximo(porNumero.length ? porNumero : candidatos, b.vencimento);
    if (!escolhido) {
      // A nota deste boleto já está lançada (pelo nº do documento), mas nenhum boleto dela tem este valor:
      // lançar como boleto novo contaria a mesma compra duas vezes.
      const notaLancada = doBanco.find(x => x.nota_id && numeroDaNota(x) && mesmoFornecedor(comoFornecedor(x), l));
      if (notaLancada) {
        avisar(l.id, `A nota deste boleto já está lançada (${descricao(notaLancada)}) com outro valor de pagamento. Se o boleto é dela, corrija o boleto da nota em Gestão de Boletos em vez de lançar outro; se for outra compra, marque Incluir.`, true);
      }
      return { ...l, boleto: { ...b, existente: null } };
    }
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
  const complemento = l.complementoDe ?? null;
  const notaId = complemento?.notaId ?? novoId('nf');
  const numeroNota = [l.numero_nota, ...(l.notas_extras ?? [])].filter(Boolean).join('/') || null;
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
          numero_nota: item.numero_nota || l.numero_nota || null,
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
          numero_nota: numeroNota,
          fornecedor_cnpj: l.cnpj || null,
          ...camposPagamento(b),
        };
      });
      const { error } = await supabase.from('boletos').insert(linhas);
      if (error) throw new Error(mensagemBanco(error, `Boleto de ${fornecedor}`));
      r.boletosNovos = linhas.length;
    }

    for (const b of l.boletos.filter(x => x.existente && !x.ignorarExistente)) {
      // Folha nova de nota já lançada: completa o boleto dela que estava sem código.
      if (complemento) {
        const { error } = await supabase.from('boletos').update({
          codigo_barras: b.codigo || null,
          valor: arred(b.valor),
          vencimento: b.vencimento,
          ...camposPagamento(b),
        }).eq('id', b.existente!.id);
        if (error) throw new Error(mensagemBanco(error, `Boleto de ${fornecedor}`));
        r.boletosCompletados++;
        continue;
      }
      const { error } = await supabase.from('boletos').update({
        nota_id: notaId,
        numero_nota: numeroNota,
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
