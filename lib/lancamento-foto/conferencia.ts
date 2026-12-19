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
  // Número da nota de origem quando várias notas foram juntadas num lançamento só.
  numero_nota?: string;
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
  // Outras notas do mesmo fornecedor pagas no(s) mesmo(s) boleto(s) deste lançamento.
  notas_extras?: string[];
  // Quantas fotos/folhas da mesma nota foram juntadas.
  folhas?: number;
  // Avisos de como as fotos foram juntadas (mostrados na revisão).
  avisosMontagem?: string[];
  // Folha nova de uma nota que já está no sistema: só os produtos novos entram, ligados à nota existente.
  complementoDe?: {
    notaId: string;
    descricao: string;
    itensRemovidos: ItemNota[];
    boletosRemovidos: BoletoLanc[];
  } | null;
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

// Identifica uma linha de produto pela quantidade e pelo total (o nome pode ter sido lido ou editado diferente).
export function chaveItem(i: { quantidade: number | string | null; valor_total: number | string | null }) {
  const q = Number(i.quantidade ?? 0);
  return `${Math.round(q * 1000) / 1000}|${arred(Number(i.valor_total ?? 0)).toFixed(2)}`;
}

type LinhaComparavel = { produto?: string | null; quantidade: number | string | null; valor_total: number | string | null };

function chaveComNome(i: LinhaComparavel) {
  return `${semAcento(String(i.produto ?? '').toLowerCase()).replace(/[^a-z0-9]/g, '')}|${chaveItem(i)}`;
}

// Itens de `novos` sem par em `existentes` pela chave (conta repetições: 2 linhas iguais só casam com 2).
function semPar<T extends LinhaComparavel>(novos: T[], existentes: LinhaComparavel[], chave: (i: LinhaComparavel) => string): T[] {
  const saldo = new Map<string, number>();
  for (const e of existentes) saldo.set(chave(e), (saldo.get(chave(e)) ?? 0) + 1);
  return novos.filter(n => {
    const k = chave(n);
    const q = saldo.get(k) ?? 0;
    if (q > 0) { saldo.set(k, q - 1); return false; }
    return true;
  });
}

// Produtos de uma foto que ainda não estão em `existentes` (outra folha da mesma nota ou foto repetida).
// - Todas as linhas batem em quantidade e total com as existentes → foto repetida: nada novo.
// - Nenhuma linha bate pelo nome → outra folha: tudo novo (produtos diferentes podem ter o mesmo preço).
// - Parte bate pelo nome → mesma folha lida/editada um pouco diferente: o resto casa por quantidade e total.
export function itensNaoRepetidos<T extends LinhaComparavel>(novos: T[], existentes: LinhaComparavel[]): T[] {
  if (novos.length === 0) return [];
  if (semPar(novos, existentes, chaveItem).length === 0) return [];
  const porNome = semPar(novos, existentes, chaveComNome);
  if (porNome.length === novos.length) return novos;
  return semPar(porNome, existentes, chaveItem);
}

// Todos os números de nota de um lançamento (a principal e as juntadas).
export function numerosDaNota(l: Pick<LancCompra, 'numero_nota' | 'notas_extras'>) {
  return [l.numero_nota, ...(l.notas_extras ?? [])].filter(n => n.length >= 3);
}

// A própria padaria aparece nas notas e boletos como cliente/pagador: Pão Quente, Day Mara Panificadora
// (razão social antiga), Taborga e Silva Panificadora — sempre com o CNPJ 55.367.466. Nunca é fornecedor.
const CNPJ_PROPRIO = '55367466';
const NOME_PROPRIO = /day\s*mara|taborga|pao\s*quente/;

export function ehPropriaPadaria(fornecedor: string | null | undefined, cnpj?: string | null) {
  return soDigitos(cnpj).startsWith(CNPJ_PROPRIO) || NOME_PROPRIO.test(semAcento(String(fornecedor ?? '').toLowerCase()));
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

interface Parcela {
  vencimento: string;
  valor: number;
}

function parcelasDe(duplicatas: RespostaIA['duplicatas']): Parcela[] {
  return (duplicatas ?? [])
    .map(d => ({ vencimento: d.vencimento ?? '', valor: arred(num(d.valor) ?? 0) }))
    .filter(d => d.vencimento && d.valor > 0);
}

// Mesma parcela lida em duas folhas da mesma nota conta uma vez só.
function unirParcelas(a: Parcela[], b: Parcela[]): Parcela[] {
  const out = [...a];
  for (const p of b) {
    if (!out.some(x => x.vencimento === p.vencimento && Math.abs(x.valor - p.valor) <= 0.05)) out.push(p);
  }
  return out;
}

// Notas diferentes pagas juntas: o fornecedor cobra por data, então as parcelas do mesmo dia somam.
function somarParcelasPorData(listas: Parcela[][]): Parcela[] {
  const porData = new Map<string, number>();
  for (const p of listas.flat()) porData.set(p.vencimento, arred((porData.get(p.vencimento) ?? 0) + p.valor));
  return [...porData.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([vencimento, valor]) => ({ vencimento, valor }));
}

function boletosSemFoto(compra: LancCompra, parcelas: Parcela[]): BoletoLanc[] {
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

interface CompraMontada {
  lanc: LancCompra;
  parcelas: Parcela[];
}

function avisarMontagem(l: LancCompra, texto: string) {
  l.avisosMontagem = [...(l.avisosMontagem ?? []), texto];
}

function menorData(a: string, b: string) {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

// Várias fotos com o MESMO número de nota e o mesmo fornecedor são folhas (ou fotos repetidas) da mesma nota:
// viram um lançamento só, com os produtos de todas as folhas e um único conjunto de boletos.
function juntarFolhas(compras: CompraMontada[], removidos: Set<string>): CompraMontada[] {
  const out: CompraMontada[] = [];
  for (const c of compras) {
    const alvo = c.lanc.numero_nota.length >= 3
      ? out.find(o => o.lanc.numero_nota === c.lanc.numero_nota && mesmoFornecedor(o.lanc, c.lanc))
      : undefined;
    if (!alvo) {
      out.push(c);
      continue;
    }
    const a = alvo.lanc;
    const b = c.lanc;
    const novos = itensNaoRepetidos(b.itens, a.itens);
    a.itens = [...a.itens, ...novos];
    a.fotoIds = [...a.fotoIds, ...b.fotoIds];
    a.data = menorData(a.data, b.data);
    a.cnpj = a.cnpj || b.cnpj;
    a.observacoes = [a.observacoes, b.observacoes].filter(Boolean).join(' · ');
    // O total impresso costuma estar em uma folha só; a soma de todas as folhas também vale como total.
    a.valor_total = arred(Math.max(a.valor_total, b.valor_total, somaItens(a.itens)));
    alvo.parcelas = unirParcelas(alvo.parcelas, c.parcelas);
    if (novos.length === 0 && b.itens.length > 0) {
      avisarMontagem(a, 'Foto repetida da mesma nota: os produtos entraram uma vez só.');
    } else {
      a.folhas = (a.folhas ?? 1) + 1;
    }
    removidos.add(b.id);
  }
  for (const c of out) {
    if ((c.lanc.folhas ?? 1) > 1) {
      avisarMontagem(c.lanc, `Nota com ${c.lanc.folhas} folhas: os produtos de todas as folhas foram juntados num lançamento só (sem boleto repetido).`);
    }
  }
  return out;
}

// Junta notas DIFERENTES do mesmo fornecedor num lançamento só (pagas pelo mesmo boleto).
function agruparNotas(grupo: CompraMontada[], removidos: Set<string>): CompraMontada {
  const [base, ...resto] = grupo;
  const a = base.lanc;
  const comNumero = (c: CompraMontada) => c.lanc.itens.map(i => ({ ...i, numero_nota: i.numero_nota || c.lanc.numero_nota }));
  a.itens = grupo.flatMap(comNumero);
  a.notas_extras = [...(a.notas_extras ?? []), ...resto.flatMap(c => numerosDaNota(c.lanc))]
    .filter((n, i, arr) => n !== a.numero_nota && arr.indexOf(n) === i);
  a.valor_total = arred(grupo.reduce((s, c) => s + c.lanc.valor_total, 0));
  a.fotoIds = grupo.flatMap(c => c.lanc.fotoIds);
  a.data = grupo.reduce((d, c) => menorData(d, c.lanc.data), a.data);
  a.boletos = grupo.flatMap(c => c.lanc.boletos);
  a.observacoes = grupo.map(c => c.lanc.observacoes).filter(Boolean).join(' · ');
  a.avisosMontagem = [...new Set(grupo.flatMap(c => c.lanc.avisosMontagem ?? []))];
  base.parcelas = somarParcelasPorData(grupo.map(c => c.parcelas));
  for (const c of resto) removidos.add(c.lanc.id);
  const nums = numerosDaNota(a);
  avisarMontagem(a, `Notas ${nums.join(' e ')} do mesmo fornecedor pagas no mesmo boleto: juntadas num lançamento só, com os produtos ligados a esse boleto.`);
  return base;
}

function pontuarNota(c: CompraMontada, boleto: BoletoLanc, docBoleto: { fornecedor: string; cnpj?: string | null }, numDoc: string) {
  const { lanc, parcelas } = c;
  const jaUsado = lanc.boletos.reduce((s, x) => s + x.valor, 0);
  if (jaUsado + boleto.valor > lanc.valor_total + 0.05) return 0;
  const porValor = Math.abs(boleto.valor - lanc.valor_total) <= 0.05;
  const parcelaMesmoDia = parcelas.some(p => p.vencimento === boleto.vencimento && Math.abs(p.valor - boleto.valor) <= 0.05);
  const porParcela = parcelaMesmoDia || parcelas.some(p => Math.abs(p.valor - boleto.valor) <= 0.05);
  const porNumero = numDoc.length >= 3 && numerosDaNota(lanc).some(n => numDoc.includes(n) || n.includes(numDoc));
  if (mesmoFornecedor(docBoleto, lanc)) {
    if (!porValor && !porParcela && !porNumero) return 0;
  } else if (!(porNumero && (porValor || porParcela))) {
    // Beneficiário diferente (banco/factoring): só junta se número da nota E valor baterem.
    return 0;
  }
  return 1 + (porNumero ? 4 : 0) + (parcelaMesmoDia ? 3 : porParcela ? 2 : 0) + (porValor ? 2 : 0);
}

// Escolhe a nota que mais combina com o boleto (número da nota > parcela do mesmo dia > valor).
function melhorNota(compras: CompraMontada[], boleto: BoletoLanc, docBoleto: { fornecedor: string; cnpj?: string | null }, numDoc: string) {
  let melhor: CompraMontada | null = null;
  let pontos = 0;
  for (const c of compras) {
    const p = pontuarNota(c, boleto, docBoleto, numDoc);
    if (p > pontos) { melhor = c; pontos = p; }
  }
  return melhor;
}

// Boleto que não fecha com nenhuma nota sozinha: procura 2+ notas do mesmo fornecedor (ainda sem boleto)
// cujo total — ou cujas parcelas do mesmo vencimento — somam o valor do boleto.
function acharGrupoDeNotas(compras: CompraMontada[], boleto: BoletoLanc, docBoleto: { fornecedor: string; cnpj?: string | null }) {
  const cands = compras.filter(c =>
    !c.lanc.boletos.some(b => b.origem === 'foto') && c.lanc.valor_total > 0 && mesmoFornecedor(docBoleto, c.lanc));
  if (cands.length < 2 || cands.length > 10) return null;
  const formas: ((c: CompraMontada) => number | null)[] = [
    c => c.lanc.valor_total,
    c => c.parcelas.find(p => p.vencimento === boleto.vencimento)?.valor ?? null,
  ];
  for (const valorDe of formas) {
    const valores = cands.map(valorDe);
    for (let mask = 1; mask < 1 << cands.length; mask++) {
      const idx = cands.map((_, i) => i).filter(i => mask & (1 << i));
      if (idx.length < 2 || idx.some(i => valores[i] == null)) continue;
      const soma = idx.reduce((s, i) => s + (valores[i] as number), 0);
      if (Math.abs(soma - boleto.valor) <= 0.05) return idx.map(i => cands[i]);
    }
  }
  return null;
}

// Monta os lançamentos de revisão a partir das fotos lidas: junta folhas da mesma nota, depois cada boleto
// com a nota do mesmo fornecedor (CNPJ ou nome) e mesmo valor / parcela / número de nota.
export function montarLancamentos(fotos: FotoProcessada[], categorias: CategoriaBoleto[]): Lancamento[] {
  const lancs: Lancamento[] = [];
  let compras: CompraMontada[] = [];
  const boletosSoltos: { fotoId: string; r: RespostaIA }[] = [];
  const removidos = new Set<string>();

  for (const f of fotos) {
    const r = { ...f.resultado };
    if (f.tipo === 'entrada' || r.tipo === 'faturamento') {
      const meios: Record<string, number> = {};
      for (const k of MEIOS_PADRAO) meios[k] = arred(num(r.meios?.[k]) ?? 0);
      lancs.push({
        id: novoId('lf'), tipo: 'faturamento', fotoIds: [f.id], incluir: true, salvo: false,
        observacoes: r.observacoes ?? '', data: r.data ?? '', valor: num(r.valor) ?? 0, meios,
      });
      continue;
    }

    // A IA às vezes troca fornecedor e cliente: a própria padaria nunca é fornecedor.
    // Fica em branco (para não criar fornecedor errado) e é preenchido pelo boleto ou à mão na revisão.
    if (r.tipo !== 'faturamento' && ehPropriaPadaria(r.fornecedor, r.cnpj)) {
      r.fornecedor = '';
      r.cnpj = '';
      r.observacoes = [r.observacoes, 'O fornecedor lido era a própria padaria (Pão Quente / Day Mara / Taborga) — informe o fornecedor certo.'].filter(Boolean).join(' · ');
    } else if (soDigitos(r.cnpj).startsWith(CNPJ_PROPRIO)) {
      r.cnpj = '';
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
    compras.push({ lanc, parcelas: parcelasDe(r.duplicatas) });
    lancs.push(lanc);
  }

  compras = juntarFolhas(compras, removidos);

  // 1ª passada: cada boleto com a nota que mais combina.
  const soltos: { fotoId: string; r: RespostaIA; boleto: BoletoLanc; doc: { fornecedor: string; cnpj?: string | null }; numDoc: string }[] = [];
  const casar = (s: (typeof soltos)[number]) => {
    const nota = melhorNota(compras, s.boleto, s.doc, s.numDoc);
    if (!nota) return false;
    // Nota com fornecedor em branco (lido como a própria padaria): usa o beneficiário do boleto.
    if (!nota.lanc.fornecedor.trim() && s.doc.fornecedor.trim()) {
      nota.lanc.fornecedor = s.doc.fornecedor;
      nota.lanc.cnpj = nota.lanc.cnpj || soDigitos(s.doc.cnpj);
    }
    nota.lanc.boletos.push(s.boleto);
    nota.lanc.fotoIds.push(s.fotoId);
    return true;
  };
  for (const b of boletosSoltos) {
    const s = { fotoId: b.fotoId, r: b.r, boleto: boletoDaFoto(b.fotoId, b.r), doc: { fornecedor: b.r.fornecedor ?? '', cnpj: b.r.cnpj }, numDoc: numeroDoc(b.r.numero_documento) };
    if (!casar(s)) soltos.push(s);
  }

  // 2ª passada: boleto único para várias notas do mesmo fornecedor (pedido que não coube numa nota só).
  let restantes = soltos.filter(s => {
    const grupo = acharGrupoDeNotas(compras, s.boleto, s.doc);
    if (!grupo) return true;
    const junto = agruparNotas(grupo, removidos);
    compras = compras.filter(c => !grupo.includes(c) || c === junto);
    junto.lanc.boletos.push(s.boleto);
    junto.lanc.fotoIds.push(s.fotoId);
    return false;
  });
  // 3ª passada: as outras parcelas do mesmo grupo agora fecham com as parcelas somadas por data.
  restantes = restantes.filter(s => !casar(s));

  for (const s of restantes) {
    const categoria = categoriaValida(categorias, s.r.categoria_boleto, CATEGORIA_INSUMOS);
    lancs.push({
      id: novoId('lb'), tipo: 'boleto', fotoIds: [s.fotoId], incluir: true, salvo: false, observacoes: s.r.observacoes ?? '',
      fornecedor: s.r.fornecedor ?? '', cnpj: soDigitos(s.r.cnpj), numero_documento: s.numDoc,
      categoria_boleto: categoria, sub_categoria: subcatValida(categorias, categoria, s.r.sub_categoria), boleto: s.boleto,
    });
  }

  for (const { lanc, parcelas } of compras) {
    if (lanc.boletos.length > 0) {
      const somaBoletos = lanc.boletos.reduce((s, x) => s + x.valor, 0);
      if (somaBoletos < lanc.valor_total - 0.05) {
        const usados = new Set<string>();
        const faltantes = parcelas.filter(p => {
          const b = lanc.boletos.find(x => !usados.has(x.id) && Math.abs(x.valor - p.valor) <= 0.05);
          if (b) { usados.add(b.id); return false; }
          return true;
        });
        lanc.boletos.push(...boletosSemFoto(lanc, faltantes).filter(x => x.origem === 'duplicata'));
      }
    } else {
      lanc.boletos = boletosSemFoto(lanc, parcelas);
    }
  }

  return lancs.filter(l => !removidos.has(l.id));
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
    alertas.push(...(l.avisosMontagem ?? []));
    if (l.complementoDe) {
      for (const b of l.boletos) alertas.push(...alertasDoBoleto(b));
      return alertas;
    }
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
