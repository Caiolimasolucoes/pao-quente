import { diasEntre, formatCurrency, formatDate, hojeISO, somarDias } from './utils';

export interface Boleto {
  id: string;
  unidade_id: string;
  fornecedor: string | null;
  categoria: string | null;
  sub_categoria: string | null;
  valor: number;
  valor_pago: number | null;
  vencimento: string | null;
  data_pagamento: string | null;
  status: string | null;
  vinculado_compra: boolean | null;
  criado_em: string | null;
  codigo_barras?: string | null;
  nota_id?: string | null;
  numero_nota?: string | null;
}

export type Situacao = 'pago' | 'pendente' | 'vencido';
export type Visao = 'vencidos' | 'hoje' | 'semana' | 'avencer' | 'lancados' | 'pagos' | 'todos';

/** "Esta semana" = de hoje até daqui a 7 dias (igual ao sininho). */
export const DIAS_SEMANA = 7;
export const DIAS_LANCADOS = 30;

export function situacao(b: Pick<Boleto, 'status' | 'vencimento'>, hoje: string): Situacao {
  if (b.status === 'pago') return 'pago';
  return b.vencimento && b.vencimento < hoje ? 'vencido' : 'pendente';
}

/** "Vence hoje", "Venceu há 3 dias", "Vence em 2 dias". */
export function textoPrazo(vencimento: string | null, hoje: string): string {
  if (!vencimento) return 'Sem vencimento';
  const d = diasEntre(hoje, vencimento);
  if (d === 0) return 'Vence hoje';
  if (d === 1) return 'Vence amanhã';
  if (d === -1) return 'Venceu ontem';
  return d > 0 ? `Vence em ${d} dias` : `Venceu há ${-d} dias`;
}

/** "Segunda, 28/12". */
export function diaSemana(data: string): string {
  const nome = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' })
    .format(new Date(`${data}T00:00:00Z`)).replace('-feira', '');
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)}, ${formatDate(data).slice(0, 5)}`;
}

export const dataLancamento = (b: Pick<Boleto, 'criado_em'>) => (b.criado_em ? hojeISO(b.criado_em) : null);

export const somar = (lista: Pick<Boleto, 'valor'>[]) => lista.reduce((s, b) => s + (Number(b.valor) || 0), 0);

const porVencimento = (a: Boleto, b: Boleto) =>
  (a.vencimento ?? '9999').localeCompare(b.vencimento ?? '9999') || (a.fornecedor ?? '').localeCompare(b.fornecedor ?? '');

/** Separa os boletos nas listas da tela. `noPeriodo` só vale para Pagos e Todos. */
export function separar(boletos: Boleto[], hoje: string, noPeriodo: (data: string | null) => boolean): Record<Visao, Boleto[]> {
  const fimSemana = somarDias(hoje, DIAS_SEMANA);
  const desde = somarDias(hoje, -DIAS_LANCADOS);
  const ordem = [...boletos].sort(porVencimento);
  const abertos = ordem.filter(b => situacao(b, hoje) === 'pendente');
  return {
    vencidos: ordem.filter(b => situacao(b, hoje) === 'vencido'),
    hoje: abertos.filter(b => b.vencimento === hoje),
    semana: abertos.filter(b => b.vencimento && b.vencimento <= fimSemana),
    avencer: abertos,
    lancados: ordem.filter(b => (dataLancamento(b) ?? '') >= desde)
      .sort((a, b) => (b.criado_em ?? '').localeCompare(a.criado_em ?? '')),
    pagos: ordem.filter(b => b.status === 'pago' && noPeriodo(b.vencimento)).reverse(),
    todos: ordem.filter(b => noPeriodo(b.vencimento)).reverse(),
  };
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Procura por fornecedor, categoria, número da nota ou valor ("566,41"). */
export function procurar(boletos: Boleto[], busca: string): Boleto[] {
  const q = semAcento(busca.trim());
  if (!q) return boletos;
  const valor = q.replace(/r\$|\s/g, '');
  return boletos.filter(b => {
    if (semAcento([b.fornecedor, b.categoria, b.sub_categoria, b.numero_nota].filter(Boolean).join(' ')).includes(q)) return true;
    if (!/^[\d.,]+$/.test(valor)) return false;
    const v = Number(b.valor).toFixed(2);
    return v.replace('.', ',').startsWith(valor.replace(/\./g, '')) || v.startsWith(valor);
  }).sort((a, b) => porVencimento(b, a));
}

const MAX_LINHAS = 15;

/** Texto do aviso para mandar no WhatsApp. */
export function textoAviso(boletos: Boleto[], hoje: string, nomeUnidade?: (id: string) => string): string {
  const { vencidos, hoje: deHoje, semana } = separar(boletos, hoje, () => true);
  const proximos = semana.filter(b => b.vencimento !== hoje);

  const bloco = (titulo: string, lista: Boleto[], comData: boolean) => {
    if (lista.length === 0) return null;
    const linhas = lista.slice(0, MAX_LINHAS).map(b => {
      const data = comData && b.vencimento ? `${formatDate(b.vencimento).slice(0, 5)} - ` : '';
      const unidade = nomeUnidade ? ` (${nomeUnidade(b.unidade_id)})` : '';
      return `• ${data}${b.fornecedor || 'Sem fornecedor'}${unidade}: ${formatCurrency(Number(b.valor))}`;
    });
    if (lista.length > MAX_LINHAS) linhas.push(`• e mais ${lista.length - MAX_LINHAS}`);
    return `*${titulo}: ${lista.length} boleto${lista.length > 1 ? 's' : ''}, ${formatCurrency(somar(lista))}*\n${linhas.join('\n')}`;
  };

  const partes = [
    bloco('Vencem hoje', deHoje, false) ?? 'Nenhum boleto vence hoje.',
    bloco(`Vencem até ${formatDate(somarDias(hoje, DIAS_SEMANA)).slice(0, 5)}`, proximos, true),
    bloco('Vencidos', vencidos, true),
  ].filter(Boolean);
  // Os espaços da moeda são "não separáveis"; no WhatsApp vão como espaço comum.
  return `*Boletos da padaria* (${diaSemana(hoje)})\n\n${partes.join('\n\n')}`.replace(/\u00a0/g, ' ');
}
