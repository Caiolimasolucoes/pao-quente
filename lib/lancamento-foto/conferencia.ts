import { analisarCodigo, repararCodigo, type InfoCodigo } from './codigo-boleto';

export const CATEGORIA_INSUMOS = 'Compra de Insumos';
export const MEIOS_PADRAO = ['pix', 'debito', 'visa', 'mastercard', 'elo', 'dinheiro'];
const UNIDADES_FRACIONADAS = ['KG', 'L'];

export type TipoFoto = 'entrada' | 'despesa';
export type StatusBoleto = 'pago' | 'pendente';

export interface ItemNota {
  produto: string;
  quantidade: number | null;
  unidade: string;
  valor_unitario: number | null;
  valor_total: number;
  categoria: string;
  ajuste: string | null;
  ajusteCampo: 'quantidade' | 'valor_unitario' | 'valor_total' | null;
  conferir: boolean;
}

export interface BoletoLanc {
  id: string;
  fotoId: string | null;
  origem: 'foto' | 'duplicata' | 'a_vista';
  codigo: string;
  valor: number;
  vencimento: string;
  status: StatusBoleto;
  ajuste: string | null;
  existente: { id: string; descricao: string } | null;
  ignorarExistente?: boolean;
}

interface Base {
  id: string;
  fotoIds: string[];
  incluir: boolean;
  salvo: boolean;
  observacoes: string;
}

export interface LancFaturamento extends Base {
  tipo: 'faturamento';
  data: string;
  valor: number;
  meios: Record<string, number>;
}

export interface LancCompra extends Base {
  tipo: 'compra';
  fornecedor: string;
  cnpj: string;
  numero_nota: string;
  data: string;
  categoria_boleto: string;
  sub_categoria: string;
  itens: ItemNota[];
  valor_total: number;
  boletos: BoletoLanc[];
}

export interface LancBoleto extends Base {
  tipo: 'boleto';
  fornecedor: string;
  cnpj: string;
  numero_documento: string;
  categoria_boleto: string;
  sub_categoria: string;
  boleto: BoletoLanc;
}

export type Lancamento = LancFaturamento | LancCompra | LancBoleto;

// Resposta crua da IA (campos opcionais: a leitura pode falhar em qualquer um).
export interface RespostaIA {
  tipo?: string;
  documento?: string;
  data?: string;
  valor?: number | string;
  meios?: Record<string, number | string>;
  fornecedor?: string;
  cnpj?: string;
  numero_nota?: string;
  numero_documento?: string;
  categoria_boleto?: string;
  sub_categoria?: string;
  itens?: Partial<Record<keyof ItemNota, unknown>>[];
  valor_total?: number | string;
  vencimento?: string;
  codigo_barras?: string;
  duplicatas?: { vencimento?: string; valor?: number | string }[];
  observacoes?: string;
}

export interface FotoProcessada {
  id: string;
  tipo: TipoFoto;
  resultado: RespostaIA;
}

export interface CategoriaBoleto {
  nome: string;
  subcategorias: string[] | null;
}

export function novoId(prefixo: string) {
  return `${prefixo}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function arred(n: number, casas = 2) {
  const f = 10 ** casas;
  return Math.round(n * f) / f;
}

export function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let t = String(v).replace(/[^\d,.-]/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : null;
}

// Número de nota/documento só com dígitos e sem zeros à esquerda ("000123" → "123").
export function numeroDoc(v: unknown) {
  return soDigitos(v == null ? '' : String(v)).replace(/^0+/, '');
}

function fmtNum(n: number, casas = 3) {
  return n.toLocaleString('pt-BR', { maximumFractionDigits: casas });
}

function fmtReal(n: number) {
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 });
}

export function hojeIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function statusPadrao(vencimento: string): StatusBoleto {
  return vencimento && vencimento < hojeIso() ? 'pago' : 'pendente';
}

// Confere quantidade × valor unitário = total. O total impresso é a referência:
// primeiro tenta corrigir a quantidade, depois o valor unitário; se nada fecha, marca para conferir.
export function conferirItem(bruto: Partial<Record<keyof ItemNota, unknown>>): ItemNota {
  const unidade = String(bruto.unidade ?? 'UN').toUpperCase() || 'UN';
  const item: ItemNota = {
    produto: String(bruto.produto ?? '').trim() || 'Item sem nome',
    quantidade: num(bruto.quantidade),
    unidade,
    valor_unitario: num(bruto.valor_unitario),
    valor_total: num(bruto.valor_total) ?? 0,
    categoria: String(bruto.categoria ?? 'Mercearia') || 'Mercearia',
    ajuste: null,
    ajusteCampo: null,
    conferir: false,
  };
  const q = item.quantidade ?? 0;
  const u = item.valor_unitario ?? 0;
  const t = item.valor_total;
  const casasQtd = UNIDADES_FRACIONADAS.includes(unidade) ? 3 : 0;
  const tolerancia = (qtd: number) => 0.01 + qtd * 0.005;

  if (q > 0 && u > 0 && t > 0) {
    if (Math.abs(q * u - t) <= tolerancia(q)) return item;

    const qtdCalc = arred(t / u, casasQtd);
    if (qtdCalc > 0 && Math.abs(qtdCalc * u - t) <= tolerancia(qtdCalc)) {
      return { ...item, quantidade: qtdCalc, ajuste: `Quantidade ajustada de ${fmtNum(q)} para ${fmtNum(qtdCalc)}`, ajusteCampo: 'quantidade' };
    }
    const unitCalc = arred(t / q, 4);
    if (Math.abs(q * unitCalc - t) <= 0.01) {
      return { ...item, valor_unitario: unitCalc, ajuste: `Valor unitário ajustado de ${fmtReal(u)} para ${fmtReal(unitCalc)}`, ajusteCampo: 'valor_unitario' };
    }
    return { ...item, ajuste: `Não fecha: ${fmtNum(q)} × ${fmtReal(u)} ≠ ${fmtReal(t)}`, conferir: true };
  }

  if (q > 0 && u > 0) {
    return { ...item, valor_total: arred(q * u), ajuste: 'Total calculado (quantidade × valor unitário)', ajusteCampo: 'valor_total' };
  }
  if (q > 0 && t > 0) return { ...item, valor_unitario: arred(t / q, 4) };
  if (u > 0 && t > 0) {
    const qtdCalc = arred(t / u, 3);
    return { ...item, quantidade: qtdCalc, ajuste: 'Quantidade calculada (total ÷ valor unitário)', ajusteCampo: 'quantidade' };
  }
  if (!(t > 0)) return { ...item, ajuste: 'Item sem valor — confira', conferir: true };
  return item;
}

// Recalcula um item depois de uma edição manual na revisão (a edição do usuário apaga a marca de ajuste).
export function editarItem(item: ItemNota, patch: Partial<Pick<ItemNota, 'quantidade' | 'valor_unitario' | 'valor_total' | 'produto'>>): ItemNota {
  const novo: ItemNota = { ...item, ...patch, ajuste: null, ajusteCampo: null, conferir: false };
  const q = novo.quantidade ?? 0;
  const u = novo.valor_unitario ?? 0;
  if (('quantidade' in patch || 'valor_unitario' in patch) && q > 0 && u > 0) novo.valor_total = arred(q * u);
  return novo;
}

export function somaItens(itens: ItemNota[]) {
  return arred(itens.reduce((s, i) => s + Number(i.valor_total || 0), 0));
}

const PALAVRAS_IGNORADAS = new Set([
  'ltda', 'me', 'epp', 'sa', 's/a', 's.a', 'eireli', 'cia', 'de', 'da', 'do', 'das', 'dos', 'e', 'com', 'comercio',
  'comercial', 'industria', 'ind', 'distribuidora', 'dist', 'alimentos', 'produtos', 'prod', 'atacado', 'atacadista',
  'mercado', 'mercados', 'supermercado', 'supermercados', 'mercearia', 'padaria', 'panificadora', 'transportes',
  'transporte', 'servicos', 'brasil', 'filial', 'loja', 'lojas', 'grupo', 'santa', 'catarina', 'sul', 'norte',
]);

function semAcento(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function palavrasFornecedor(nome: string): string[] {
  return semAcento(nome.toLowerCase())
    .replace(/[^a-z0-9/ ]/g, ' ')
    .split(/\s+/)
    .filter(p => p.length > 2 && !PALAVRAS_IGNORADAS.has(p) && !/^\d+$/.test(p));
}

export function soDigitos(s: string | null | undefined) {
  return (s ?? '').replace(/\D/g, '');
}

export function mesmoFornecedor(a: { fornecedor: string; cnpj?: string | null }, b: { fornecedor: string; cnpj?: string | null }) {
  const ca = soDigitos(a.cnpj);
  const cb = soDigitos(b.cnpj);
  if (ca.length >= 8 && cb.length >= 8) return ca.slice(0, 8) === cb.slice(0, 8);
  const pa = palavrasFornecedor(a.fornecedor);
  const pb = new Set(palavrasFornecedor(b.fornecedor));
  return pa.length > 0 && pa.some(p => pb.has(p));
}

function subcategoriaInsumos(itens: ItemNota[], subcats: string[]): string {
  const porCat: Record<string, number> = {};
  for (const i of itens) porCat[i.categoria] = (porCat[i.categoria] || 0) + Number(i.valor_total || 0);
  const maior = Object.entries(porCat).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (maior && subcats.includes(maior)) return maior;
  return subcats.includes('Mercearia') ? 'Mercearia' : (subcats[0] ?? '');
}

function categoriaValida(categorias: CategoriaBoleto[], nome: string | undefined, padrao: string) {
  return categorias.find(c => c.nome === nome)?.nome ?? padrao;
}

function subcatValida(categorias: CategoriaBoleto[], categoria: string, sub: string | undefined) {
  const subs = categorias.find(c => c.nome === categoria)?.subcategorias ?? [];
  return sub && subs.includes(sub) ? sub : '';
}

export function boletoDaFoto(fotoId: string, r: RespostaIA): BoletoLanc {
  let info: InfoCodigo | null = analisarCodigo(r.codigo_barras);
  let valor = num(r.valor_total) ?? num(r.valor) ?? 0;
  let vencimento = r.vencimento || r.data || '';
  const ajustes: string[] = [];
  if (info && !info.valido) {
    const reparado = repararCodigo(r.codigo_barras, valor, vencimento);
    if (reparado) {
      info = reparado;
      ajustes.push('Código de barras corrigido automaticamente (último bloco refeito com o valor e o vencimento; os dígitos verificadores do banco conferem)');
    }
  }
  if (info?.valido) {
    if (info.valor && Math.abs(info.valor - valor) > 0.009) {
      ajustes.push(`Valor corrigido pelo código de barras (${fmtReal(valor)} → ${fmtReal(info.valor)})`);
      valor = info.valor;
    }
    if (info.vencimento && info.vencimento !== vencimento) {
      ajustes.push(`Vencimento corrigido pelo código de barras`);
      vencimento = info.vencimento;
    }
  }
  return {
    id: novoId('bl'),
    fotoId,
    origem: 'foto',
    codigo: info?.digitos ?? '',
    valor: arred(valor),
    vencimento,
    status: statusPadrao(vencimento),
    ajuste: ajustes.join('. ') || null,
    existente: null,
  };
}

function boletosSemFoto(compra: LancCompra, duplicatas: RespostaIA['duplicatas']): BoletoLanc[] {
  const parcelas = (duplicatas ?? [])
    .map(d => ({ vencimento: d.vencimento ?? '', valor: num(d.valor) ?? 0 }))
    .filter(d => d.vencimento && d.valor > 0);
  if (parcelas.length > 0) {
    return parcelas.map(p => ({
      id: novoId('bl'), fotoId: null, origem: 'duplicata' as const, codigo: '', valor: arred(p.valor),
      vencimento: p.vencimento, status: statusPadrao(p.vencimento), ajuste: null, existente: null,
    }));
  }
  return [{
    id: novoId('bl'), fotoId: null, origem: 'a_vista', codigo: '', valor: compra.valor_total,
    vencimento: compra.data, status: 'pago', ajuste: null, existente: null,
  }];
}

// Monta os lançamentos de revisão a partir das fotos lidas: junta cada boleto com a nota do mesmo
// fornecedor (CNPJ ou nome) e mesmo valor / parcela / número de nota.
export function montarLancamentos(fotos: FotoProcessada[], categorias: CategoriaBoleto[]): Lancamento[] {
  const lancs: Lancamento[] = [];
  const compras: { lanc: LancCompra; duplicatas: RespostaIA['duplicatas'] }[] = [];
  const boletosSoltos: { fotoId: string; r: RespostaIA }[] = [];

  for (const f of fotos) {
    const r = f.resultado;
    if (f.tipo === 'entrada' || r.tipo === 'faturamento') {
      const meios: Record<string, number> = {};
      for (const k of MEIOS_PADRAO) meios[k] = arred(num(r.meios?.[k]) ?? 0);
      lancs.push({
        id: novoId('lf'), tipo: 'faturamento', fotoIds: [f.id], incluir: true, salvo: false,
        observacoes: r.observacoes ?? '', data: r.data ?? '', valor: num(r.valor) ?? 0, meios,
      });
      continue;
    }

    if (r.documento === 'boleto') {
      boletosSoltos.push({ fotoId: f.id, r });
      continue;
    }

    const categoria = categoriaValida(categorias, r.categoria_boleto, CATEGORIA_INSUMOS);
    const itens = categoria === CATEGORIA_INSUMOS ? (r.itens ?? []).map(conferirItem) : [];
    if (itens.length === 0 && categoria !== CATEGORIA_INSUMOS) {
      const valor = num(r.valor_total) ?? num(r.valor) ?? 0;
      const data = r.data ?? '';
      lancs.push({
        id: novoId('lb'), tipo: 'boleto', fotoIds: [f.id], incluir: true, salvo: false, observacoes: r.observacoes ?? '',
        fornecedor: r.fornecedor ?? '', cnpj: soDigitos(r.cnpj), numero_documento: '',
        categoria_boleto: categoria, sub_categoria: subcatValida(categorias, categoria, r.sub_categoria),
        boleto: { id: novoId('bl'), fotoId: null, origem: 'a_vista', codigo: '', valor: arred(valor), vencimento: data, status: 'pago', ajuste: null, existente: null },
      });
      continue;
    }

    const subs = categorias.find(c => c.nome === categoria)?.subcategorias ?? [];
    const lanc: LancCompra = {
      id: novoId('lc'), tipo: 'compra', fotoIds: [f.id], incluir: true, salvo: false, observacoes: r.observacoes ?? '',
      fornecedor: r.fornecedor ?? '', cnpj: soDigitos(r.cnpj), numero_nota: numeroDoc(r.numero_nota),
      data: r.data ?? '', categoria_boleto: categoria,
      sub_categoria: subcatValida(categorias, categoria, r.sub_categoria) || subcategoriaInsumos(itens, subs),
      itens, valor_total: arred(num(r.valor_total) ?? somaItens(itens)), boletos: [],
    };
    compras.push({ lanc, duplicatas: r.duplicatas });
    lancs.push(lanc);
  }

  for (const b of boletosSoltos) {
    const boleto = boletoDaFoto(b.fotoId, b.r);
    const docBoleto = { fornecedor: b.r.fornecedor ?? '', cnpj: b.r.cnpj };
    const numDoc = numeroDoc(b.r.numero_documento);
    const nota = compras.find(({ lanc, duplicatas }) => {
      const jaUsado = lanc.boletos.reduce((s, x) => s + x.valor, 0);
      if (jaUsado + boleto.valor > lanc.valor_total + 0.05) return false;
      const porValor = Math.abs(boleto.valor - lanc.valor_total) <= 0.05;
      const porParcela = (duplicatas ?? []).some(d => Math.abs((num(d.valor) ?? -1) - boleto.valor) <= 0.05);
      const porNumero = lanc.numero_nota.length >= 3 && numDoc.length >= 3 && (numDoc.includes(lanc.numero_nota) || lanc.numero_nota.includes(numDoc));
      if (mesmoFornecedor(docBoleto, lanc)) return porValor || porParcela || porNumero;
      // Beneficiário diferente (banco/factoring): só junta se número da nota E valor baterem.
      return porNumero && (porValor || porParcela);
    });
    if (nota) {
      nota.lanc.boletos.push(boleto);
      nota.lanc.fotoIds.push(b.fotoId);
      continue;
    }
    const categoria = categoriaValida(categorias, b.r.categoria_boleto, CATEGORIA_INSUMOS);
    lancs.push({
      id: novoId('lb'), tipo: 'boleto', fotoIds: [b.fotoId], incluir: true, salvo: false, observacoes: b.r.observacoes ?? '',
      fornecedor: b.r.fornecedor ?? '', cnpj: soDigitos(b.r.cnpj), numero_documento: numDoc,
      categoria_boleto: categoria, sub_categoria: subcatValida(categorias, categoria, b.r.sub_categoria), boleto,
    });
  }

  for (const { lanc, duplicatas } of compras) {
    if (lanc.boletos.length > 0) {
      const somaBoletos = lanc.boletos.reduce((s, x) => s + x.valor, 0);
      if (somaBoletos < lanc.valor_total - 0.05) {
        const faltantes = (duplicatas ?? []).filter(d =>
          !lanc.boletos.some(x => Math.abs(x.valor - (num(d.valor) ?? -1)) <= 0.05));
        lanc.boletos.push(...boletosSemFoto(lanc, faltantes).filter(x => x.origem === 'duplicata'));
      }
    } else {
      lanc.boletos = boletosSemFoto(lanc, duplicatas);
    }
  }

  return lancs;
}

// Junta manualmente um boleto solto a uma nota (ou desfaz a junção).
export function juntarBoletoNaNota(lancs: Lancamento[], boletoLancId: string, compraId: string): Lancamento[] {
  const solto = lancs.find((l): l is LancBoleto => l.id === boletoLancId && l.tipo === 'boleto');
  if (!solto) return lancs;
  return lancs
    .filter(l => l.id !== boletoLancId)
    .map(l => {
      if (l.id !== compraId || l.tipo !== 'compra') return l;
      const restantes = l.boletos.filter(b =>
        b.origem === 'foto' || (b.origem === 'duplicata' && Math.abs(b.valor - solto.boleto.valor) > 0.05));
      return { ...l, fotoIds: [...l.fotoIds, ...solto.fotoIds], boletos: [...restantes, solto.boleto] };
    });
}

export function separarBoletoDaNota(lancs: Lancamento[], compraId: string, boletoId: string): Lancamento[] {
  const compra = lancs.find((l): l is LancCompra => l.id === compraId && l.tipo === 'compra');
  const boleto = compra?.boletos.find(b => b.id === boletoId);
  if (!compra || !boleto || boleto.origem !== 'foto') return lancs;
  const restantes = compra.boletos.filter(b => b.id !== boletoId);
  const novoSolto: LancBoleto = {
    id: novoId('lb'), tipo: 'boleto', fotoIds: boleto.fotoId ? [boleto.fotoId] : [], incluir: true, salvo: false,
    observacoes: '', fornecedor: compra.fornecedor, cnpj: compra.cnpj, numero_documento: '',
    categoria_boleto: compra.categoria_boleto, sub_categoria: compra.sub_categoria, boleto,
  };
  const atualizada: LancCompra = {
    ...compra,
    fotoIds: compra.fotoIds.filter(id => id !== boleto.fotoId),
    boletos: restantes.length > 0 ? restantes : boletosSemFoto(compra, []),
  };
  return lancs.flatMap(l => (l.id === compraId ? [atualizada, novoSolto] : [l]));
}

export function alertasDoLancamento(l: Lancamento): string[] {
  const alertas: string[] = [];
  const hoje = hojeIso();
  const dataRef = l.tipo === 'boleto' ? l.boleto.vencimento : l.data;
  if (!dataRef || isNaN(new Date(dataRef + 'T12:00:00').getTime())) {
    alertas.push('Data inválida — confira.');
  } else if (l.tipo !== 'boleto') {
    const dias = (new Date(hoje + 'T12:00:00').getTime() - new Date(dataRef + 'T12:00:00').getTime()) / 86_400_000;
    if (dias < -1) alertas.push('Data no futuro — confira o dia e o ano.');
    else if (dias > 90) alertas.push('Data com mais de 90 dias — confira o ano.');
  }

  if (l.tipo === 'faturamento') {
    const soma = Object.values(l.meios).reduce((s, v) => s + Number(v || 0), 0);
    if (Math.abs(soma - l.valor) > 0.05) alertas.push(`Soma dos meios (${fmtReal(soma)}) diferente do total (${fmtReal(l.valor)}).`);
    if ((l.meios.dinheiro ?? 0) < 0) alertas.push('Dinheiro ficou negativo — confira o total.');
    return alertas;
  }

  if (l.tipo === 'compra') {
    if (!(l.valor_total > 0)) alertas.push('Total da nota está zerado.');
    if (l.itens.length > 0) {
      const soma = somaItens(l.itens);
      if (Math.abs(soma - l.valor_total) > 0.05) alertas.push(`Soma dos itens (${fmtReal(soma)}) diferente do total da nota (${fmtReal(l.valor_total)}).`);
    }
    const n = l.itens.filter(i => i.conferir).length;
    if (n > 0) alertas.push(`${n} ite${n > 1 ? 'ns não fecham' : 'm não fecha'} — confira os valores em vermelho.`);
    const somaBoletos = l.boletos.reduce((s, b) => s + b.valor, 0);
    if (Math.abs(somaBoletos - l.valor_total) > 0.05) {
      alertas.push(`Boletos somam ${fmtReal(somaBoletos)}, mas a nota é ${fmtReal(l.valor_total)}.`);
    }
    for (const b of l.boletos) alertas.push(...alertasDoBoleto(b));
    return alertas;
  }

  if (!(l.boleto.valor > 0)) alertas.push('Valor do boleto está zerado.');
  alertas.push(...alertasDoBoleto(l.boleto));
  return alertas;
}

function alertasDoBoleto(b: BoletoLanc): string[] {
  if (b.origem !== 'foto') return [];
  const info = analisarCodigo(b.codigo);
  if (!info) return ['Boleto sem código de barras — confira na foto.'];
  if (!info.valido) return ['Código de barras não confere (algum dígito lido errado) — confira na foto.'];
  if (info.valor && Math.abs(info.valor - b.valor) > 0.009) return [`Valor diferente do código de barras (${fmtReal(info.valor)}).`];
  return [];
}
