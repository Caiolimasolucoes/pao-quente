'use client';

import { useState, useRef, useEffect } from 'react';
import Header from '@/components/layout/Header';
import { useUnit } from '@/contexts/UnitContext';
import { usePermissoes } from '@/contexts/PermissoesContext';
import { useFormasPagamento } from '@/contexts/FormasPagamentoContext';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency } from '@/lib/utils';
import {
  Camera, Upload, Trash2, ArrowRight, CheckCircle2, AlertCircle, AlertTriangle, Loader2, TrendingUp,
  ShoppingCart, RotateCcw, Building2, RefreshCw, FileText, Receipt, Link2, Unlink, X, Save, Plus, Filter,
} from 'lucide-react';
import {
  CATEGORIA_INSUMOS, alertasDoLancamento, arred, editarItem, juntarBoletoNaNota, montarLancamentos, novoId, num,
  separarBoletoDaNota, somaItens, ehPropriaPadaria,
  type BoletoLanc, type CategoriaBoleto, type ItemNota, type LancBoleto, type LancCompra, type LancFaturamento,
  type Lancamento, type RespostaIA, type TipoFoto,
} from '@/lib/lancamento-foto/conferencia';
import { analisarCodigo, formatarCodigo } from '@/lib/lancamento-foto/codigo-boleto';
import {
  carregarSessao, hashTexto, limparSessao, removerFotoSalva, salvarFoto, salvarMeta, type FotoSalva,
} from '@/lib/lancamento-foto/armazenamento';
import {
  esquemaPronto, gravarLancamento, recalcularMeiosMes, verificarNoBanco, type AvisoBanco,
} from '@/lib/lancamento-foto/gravacao';

type Etapa = 'captura' | 'revisao';

const SIMULTANEAS = 3;
const MAX_TENTATIVAS = 3;
const ESPERA_TENTATIVA = [0, 3000, 8000];
const TEMPO_LIMITE_MS = 150_000;

interface ConsumoMes {
  fotos: { n: number; custo: number };
  insights: { n: number; custo: number };
}

const CHAVE_COTACAO = 'pq_cotacao_usd';
const COTACAO_PADRAO = 5.5;
// Custo de referência por foto (US$), medido em testes com o cache ligado: boleto ≈ 0,005,
// nota com muitos itens ≈ 0,02–0,03. Usado até haver leituras suficientes no mês para tirar a média real.
const CUSTO_REF_FOTO = 0.015;

async function buscarConsumo(): Promise<{ consumo: ConsumoMes | null; cotacaoSalva: number | null }> {
  let cotacaoSalva: number | null = null;
  try {
    const salva = Number(localStorage.getItem(CHAVE_COTACAO));
    if (salva > 0) cotacaoSalva = salva;
  } catch { /* localStorage indisponível */ }

  const agora = new Date();
  const inicioMes = new Date(agora.getFullYear(), agora.getMonth(), 1).toISOString();
  const { data, error } = await createClient().from('uso_ia').select('rota, custo_usd').gte('criado_em', inicioMes);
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

function mensagemErro(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

function esperar(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function fmtData(d: string) {
  return d ? d.split('-').reverse().join('/') : '—';
}

function dataValida(d: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d + 'T12:00:00').getTime());
}

// Reduz a foto para o tamanho que a IA aproveita (lado maior 1568px), mantendo nitidez para ler os números.
function reduzirImagem(file: File, maxDim = 1568, qualidade = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) { height = Math.round(height * maxDim / width); width = maxDim; }
        else { width = Math.round(width * maxDim / height); height = maxDim; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) { URL.revokeObjectURL(url); reject(new Error('Canvas indisponível')); return; }
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', qualidade).split(',')[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Imagem inválida')); };
    img.src = url;
  });
}

function srcFoto(f: FotoSalva) {
  return `data:image/jpeg;base64,${f.base64}`;
}

// Problemas que impedem gravar (diferente dos alertas, que só pedem conferência).
function bloqueios(l: Lancamento): string[] {
  const b: string[] = [];
  if (l.tipo === 'faturamento') {
    if (!dataValida(l.data)) b.push('data');
    if (!(l.valor > 0)) b.push('total');
    return b;
  }
  if (!l.fornecedor.trim() || ehPropriaPadaria(l.fornecedor, l.cnpj)) b.push('fornecedor (não pode ser a própria padaria)');
  if (l.tipo === 'compra') {
    if (!dataValida(l.data)) b.push('data da nota');
    if (!(l.valor_total > 0)) b.push('total da nota');
    if (l.boletos.length === 0 && !l.complementoDe) b.push('boleto/pagamento');
    for (const x of l.boletos) {
      if (!dataValida(x.vencimento)) b.push('vencimento do boleto');
      if (!(x.valor > 0)) b.push('valor do boleto');
    }
    return [...new Set(b)];
  }
  if (!dataValida(l.boleto.vencimento)) b.push('vencimento');
  if (!(l.boleto.valor > 0)) b.push('valor');
  return b;
}

function resumoLeitura(r: RespostaIA | null, tipo: TipoFoto) {
  if (!r) return '';
  const valor = num(r.valor_total) ?? num(r.valor) ?? 0;
  if (tipo === 'entrada' || r.tipo === 'faturamento') return `Faturamento ${fmtData(r.data ?? '')} · ${formatCurrency(valor)}`;
  const doc = r.documento === 'boleto' ? 'Boleto' : r.documento === 'nota' ? 'Nota' : 'Despesa';
  const itens = r.itens?.length ? ` · ${r.itens.length} ite${r.itens.length > 1 ? 'ns' : 'm'}` : '';
  return `${doc} · ${r.fornecedor || 'sem fornecedor'} · ${formatCurrency(valor)}${itens}`;
}

export default function LancamentoFotosPage() {
  const { unidades } = useUnit();
  const { unidadeRestrita, verConsumoIA } = usePermissoes();
  const { formas } = useFormasPagamento();
  const [unidadeEscolhida, setUnidadeEscolhida] = useState('1');
  const unidadeId = unidadeRestrita ?? unidadeEscolhida;

  const [carregado, setCarregado] = useState(false);
  const [restaurado, setRestaurado] = useState<{ fotos: number; lancs: number } | null>(null);
  const [fotos, setFotos] = useState<FotoSalva[]>([]);
  const fotosRef = useRef<FotoSalva[]>([]);
  const [lancamentos, setLancamentos] = useState<Lancamento[]>([]);
  const [avisosBanco, setAvisosBanco] = useState<Record<string, AvisoBanco>>({});
  const [errosLanc, setErrosLanc] = useState<Record<string, string>>({});
  const [etapa, setEtapa] = useState<Etapa>('captura');
  const [tipoNovas, setTipoNovas] = useState<TipoFoto>('despesa');
  const [processando, setProcessando] = useState(false);
  const [montando, setMontando] = useState(false);
  const [salvando, setSalvando] = useState<{ feitos: number; total: number } | null>(null);
  const [salvandoId, setSalvandoId] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<{ tipo: 'erro' | 'info'; texto: string } | null>(null);
  const [esquemaOk, setEsquemaOk] = useState<boolean | null>(null);
  const [categoriasBoleto, setCategoriasBoleto] = useState<CategoriaBoleto[]>([]);
  const [soAtencao, setSoAtencao] = useState(false);
  const [fotoAberta, setFotoAberta] = useState<string | null>(null);
  const [confirmarDescarte, setConfirmarDescarte] = useState(false);
  const [consumo, setConsumo] = useState<ConsumoMes | null>(null);
  const [consumoIndisponivel, setConsumoIndisponivel] = useState(false);
  const [cotacao, setCotacao] = useState(COTACAO_PADRAO);

  const cameraRef = useRef<HTMLInputElement>(null);
  const rodandoRef = useRef(false);
  const pararRef = useRef(false);
  const emAndamentoRef = useRef(new Set<string>());
  const wakeRef = useRef<WakeLockSentinel | null>(null);
  const jaDesmarcadosRef = useRef(new Set<string>());

  const ocupado = processando || salvando !== null || montando;

  // ---------- carregamento inicial ----------
  useEffect(() => {
    carregarSessao().then(({ fotos: salvas, meta }) => {
      fotosRef.current = salvas;
      setFotos(salvas);
      if (meta) {
        setLancamentos(meta.lancamentos ?? []);
        setEtapa(meta.etapa ?? 'captura');
        if (meta.unidadeId) setUnidadeEscolhida(meta.unidadeId);
      }
      const nLancs = meta?.lancamentos?.filter(l => !l.salvo).length ?? 0;
      const nFotos = salvas.filter(f => !f.usadaEm).length;
      if (nLancs > 0 || nFotos > 0) setRestaurado({ fotos: nFotos, lancs: nLancs });
      setCarregado(true);
    });
    buscarConsumo().then(aplicarConsumo);
    esquemaPronto().then(setEsquemaOk);
    createClient()
      .from('categorias_boleto')
      .select('nome, subcategorias')
      .order('nome')
      .then(({ data }) => setCategoriasBoleto((data ?? []).filter(c => c.nome !== 'Teste Boleto')));
  }, []);

  useEffect(() => {
    if (!carregado) return;
    salvarMeta({ etapa, unidadeId: unidadeEscolhida, lancamentos, atualizadoEm: Date.now() });
  }, [carregado, etapa, unidadeEscolhida, lancamentos]);

  // Avisa antes de fechar a página no meio da leitura ou da gravação.
  useEffect(() => {
    if (!ocupado) return;
    const aviso = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', aviso);
    return () => window.removeEventListener('beforeunload', aviso);
  }, [ocupado]);

  // Mantém a tela acesa enquanto lê/grava, para o celular não apagar no meio do lote.
  useEffect(() => {
    if (!ocupado) {
      wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
      return;
    }
    const pedir = () => {
      if (document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
      navigator.wakeLock.request('screen').then(s => { wakeRef.current = s; }).catch(() => {});
    };
    pedir();
    document.addEventListener('visibilitychange', pedir);
    return () => document.removeEventListener('visibilitychange', pedir);
  }, [ocupado]);

  function aplicarConsumo(r: Awaited<ReturnType<typeof buscarConsumo>>) {
    if (r.cotacaoSalva) setCotacao(r.cotacaoSalva);
    setConsumoIndisponivel(r.consumo === null);
    setConsumo(r.consumo);
  }

  function alterarCotacao(valor: number) {
    setCotacao(valor);
    try { localStorage.setItem(CHAVE_COTACAO, String(valor)); } catch { /* ignora */ }
  }

  // ---------- fotos ----------
  function definirFotos(lista: FotoSalva[]) {
    fotosRef.current = lista;
    setFotos(lista);
  }

  function atualizarFoto(id: string, patch: Partial<FotoSalva>) {
    const atual = fotosRef.current.find(f => f.id === id);
    if (!atual) return;
    const nova = { ...atual, ...patch };
    definirFotos(fotosRef.current.map(f => (f.id === id ? nova : f)));
    salvarFoto(nova);
  }

  async function adicionarArquivos(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const arquivos = Array.from(input.files ?? []);
    input.value = '';
    if (arquivos.length === 0) return;
    setMensagem(null);
    let repetidas = 0;
    let falhas = 0;
    let ordem = fotosRef.current.reduce((m, f) => Math.max(m, f.ordem), 0);
    for (const arquivo of arquivos) {
      try {
        const chave = `${arquivo.name}|${arquivo.size}|${arquivo.lastModified}`;
        const base64 = await reduzirImagem(arquivo);
        const hash = hashTexto(base64);
        if (fotosRef.current.some(f => f.hash === hash || f.chave === chave)) { repetidas++; continue; }
        const foto: FotoSalva = {
          id: novoId('foto'), ordem: ++ordem, nome: arquivo.name, chave, hash, base64, tipo: tipoNovas,
          status: 'pendente', tentativas: 0, resultado: null, erro: null, custoUsd: null, usadaEm: null,
        };
        definirFotos([...fotosRef.current, foto]);
        await salvarFoto(foto);
      } catch {
        falhas++;
      }
    }
    const partes: string[] = [];
    if (repetidas) partes.push(`${repetidas} foto${repetidas > 1 ? 's' : ''} repetida${repetidas > 1 ? 's' : ''} ignorada${repetidas > 1 ? 's' : ''}`);
    if (falhas) partes.push(`${falhas} arquivo${falhas > 1 ? 's' : ''} não pôde ser lido`);
    if (partes.length) setMensagem({ tipo: falhas ? 'erro' : 'info', texto: partes.join(' · ') + '.' });
  }

  function mudarTipo(id: string, tipo: TipoFoto) {
    const f = fotosRef.current.find(x => x.id === id);
    if (!f || f.tipo === tipo || emAndamentoRef.current.has(id)) return;
    // Foto já lida com o tipo errado volta para a fila para ser lida de novo.
    atualizarFoto(id, { tipo, status: 'pendente', resultado: null, erro: null, tentativas: 0 });
  }

  function marcarTodas(tipo: TipoFoto) {
    for (const f of fotosRef.current) {
      if (!f.usadaEm && f.status !== 'lida' && !emAndamentoRef.current.has(f.id) && f.tipo !== tipo) {
        atualizarFoto(f.id, { tipo });
      }
    }
    setTipoNovas(tipo);
  }

  function removerFoto(id: string) {
    if (emAndamentoRef.current.has(id)) return;
    definirFotos(fotosRef.current.filter(f => f.id !== id));
    removerFotoSalva(id);
  }

  function tentarNovamente(id?: string) {
    for (const f of fotosRef.current) {
      if (f.status === 'erro' && (!id || f.id === id)) atualizarFoto(f.id, { status: 'pendente', erro: null, tentativas: 0 });
    }
    processarFila();
  }

  // ---------- leitura pela IA (3 por vez, com novas tentativas) ----------
  async function lerFoto(foto: FotoSalva): Promise<void> {
    atualizarFoto(foto.id, { status: 'processando', erro: null });
    let ultimaFalha = 'Erro desconhecido';
    let custo = foto.custoUsd ?? 0;

    for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
      if (pararRef.current) break;
      if (ESPERA_TENTATIVA[tentativa - 1]) await esperar(ESPERA_TENTATIVA[tentativa - 1]);
      const controle = new AbortController();
      const limite = setTimeout(() => controle.abort(), TEMPO_LIMITE_MS);
      try {
        const res = await fetch('/api/processar-foto', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: foto.base64, tipo: foto.tipo }),
          signal: controle.signal,
        });
        const dados = (await res.json().catch(() => ({ error: `Erro ${res.status} no servidor` }))) as
          RespostaIA & { error?: string; _uso?: { custo_usd?: number } };
        if (dados._uso?.custo_usd) custo += dados._uso.custo_usd;

        if (res.status === 401) {
          pararRef.current = true;
          ultimaFalha = 'Sua sessão expirou. Entre no sistema de novo e toque em "Tentar de novo".';
          break;
        }
        if (res.ok && !dados.error) {
          atualizarFoto(foto.id, { status: 'lida', resultado: dados, erro: null, tentativas: tentativa, custoUsd: arred(custo, 5) });
          return;
        }
        ultimaFalha = dados.error || `Erro ${res.status}`;
        if (res.status === 400) break;
      } catch (err) {
        ultimaFalha = controle.signal.aborted ? 'A leitura demorou demais.' : `Falha de conexão (${mensagemErro(err)}).`;
      } finally {
        clearTimeout(limite);
      }
    }
    atualizarFoto(foto.id, { status: 'erro', erro: ultimaFalha, tentativas: MAX_TENTATIVAS, custoUsd: custo ? arred(custo, 5) : null });
  }

  async function processarFila() {
    if (rodandoRef.current) return;
    rodandoRef.current = true;
    pararRef.current = false;
    setProcessando(true);
    setMensagem(null);
    const trabalhador = async () => {
      while (!pararRef.current) {
        const proxima = fotosRef.current.find(f => f.status === 'pendente' && !f.usadaEm && !emAndamentoRef.current.has(f.id));
        if (!proxima) return;
        emAndamentoRef.current.add(proxima.id);
        try {
          await lerFoto(proxima);
        } finally {
          emAndamentoRef.current.delete(proxima.id);
        }
      }
    };
    // Os leitores começam com alguns segundos de diferença: assim o primeiro grava o prompt no
    // cache da IA e os outros já leem dele (custa 10%), em vez de os três pagarem a gravação.
    await Promise.all(Array.from({ length: SIMULTANEAS }, (_, i) => esperar(i * 4000).then(trabalhador)));
    rodandoRef.current = false;
    setProcessando(false);
    buscarConsumo().then(aplicarConsumo);
    if (pararRef.current) {
      setMensagem({ tipo: 'erro', texto: 'Sua sessão expirou. Entre no sistema de novo (em outra aba) e toque em "Tentar de novo" — nada foi perdido.' });
    }
  }

  // ---------- revisão ----------
  // Confere com o banco e desmarca (uma única vez) o que parecer duplicado.
  async function conferirComBanco(lista: Lancamento[], unidade: string): Promise<{ lista: Lancamento[]; desmarcados: number }> {
    try {
      const { lancamentos: conferidos, avisos } = await verificarNoBanco(lista, unidade);
      let desmarcados = 0;
      const finais = conferidos.map(l => {
        if (!l.salvo && avisos[l.id]?.duplicado && !jaDesmarcadosRef.current.has(l.id)) {
          jaDesmarcadosRef.current.add(l.id);
          if (l.incluir) desmarcados++;
          return { ...l, incluir: false };
        }
        return l;
      });
      setAvisosBanco(avisos);
      return { lista: finais, desmarcados };
    } catch (err) {
      setMensagem({ tipo: 'erro', texto: mensagemErro(err) });
      return { lista, desmarcados: 0 };
    }
  }

  async function montarRevisao() {
    const prontas = fotosRef.current.filter(f => f.status === 'lida' && !f.usadaEm && f.resultado);
    setMontando(true);
    setMensagem(null);
    const novos = montarLancamentos(
      prontas.map(f => ({ id: f.id, tipo: f.tipo, resultado: f.resultado! })),
      categoriasBoleto,
    );
    for (const f of prontas) atualizarFoto(f.id, { usadaEm: 'revisao' });
    const { lista } = await conferirComBanco([...lancamentos, ...novos], unidadeId);
    setLancamentos(lista);
    setEtapa('revisao');
    setMontando(false);
    window.scrollTo({ top: 0 });
  }

  async function trocarUnidade(nova: string) {
    setUnidadeEscolhida(nova);
    if (etapa === 'revisao' && lancamentos.length) {
      setMontando(true);
      const { lista } = await conferirComBanco(lancamentos, nova);
      setLancamentos(lista);
      setMontando(false);
    }
  }

  function atualizarLanc(id: string, mudar: (l: Lancamento) => Lancamento) {
    setLancamentos(prev => prev.map(l => (l.id === id ? mudar(l) : l)));
    setErrosLanc(prev => {
      if (!prev[id]) return prev;
      const copia = { ...prev };
      delete copia[id];
      return copia;
    });
  }

  async function salvarLista(alvos: Lancamento[]) {
    if (!esquemaOk) {
      setMensagem({ tipo: 'erro', texto: 'Antes de salvar, rode o arquivo supabase/patch_notas_boletos.sql no Supabase (veja o aviso no topo).' });
      return;
    }
    setMensagem(null);
    setSalvando({ feitos: 0, total: alvos.length });

    // Confere de novo com o banco logo antes de gravar (alguém pode ter lançado algo nesse meio tempo).
    const { lista: conferidos, desmarcados } = await conferirComBanco(lancamentos, unidadeId);
    setLancamentos(conferidos);

    const erros: Record<string, string> = {};
    const mesesFat = new Set<string>();
    let ok = 0;
    for (let i = 0; i < alvos.length; i++) {
      setSalvando({ feitos: i, total: alvos.length });
      const l = conferidos.find(x => x.id === alvos[i].id);
      if (!l || l.salvo || !l.incluir) continue;
      const travas = bloqueios(l);
      if (travas.length) { erros[l.id] = `Corrija antes de salvar: ${travas.join(', ')}.`; continue; }
      setSalvandoId(l.id);
      try {
        await gravarLancamento(l, unidadeId);
        setLancamentos(prev => prev.map(x => (x.id === l.id ? { ...x, salvo: true } : x)));
        if (l.tipo === 'faturamento') mesesFat.add(l.data.slice(0, 7) + '-01');
        ok++;
      } catch (err) {
        erros[l.id] = mensagemErro(err);
      }
    }
    for (const mes of mesesFat) {
      try { await recalcularMeiosMes(unidadeId, mes, formas); } catch { /* o gráfico é refeito na próxima gravação */ }
    }
    setSalvandoId(null);
    setSalvando(null);
    setErrosLanc(prev => ({ ...prev, ...erros }));

    const nErros = Object.keys(erros).length;
    const partes = [`${ok} lançamento${ok === 1 ? '' : 's'} salvo${ok === 1 ? '' : 's'}`];
    if (desmarcados) partes.push(`${desmarcados} desmarcado${desmarcados > 1 ? 's' : ''} por parecer${desmarcados > 1 ? 'em' : ''} duplicado${desmarcados > 1 ? 's' : ''}`);
    if (nErros) partes.push(`${nErros} com problema (em vermelho nos cartões) — corrija e salve de novo; o que já foi salvo não duplica`);
    setMensagem({ tipo: nErros || desmarcados ? 'erro' : 'info', texto: partes.join(' · ') + '.' });
  }

  async function descartarTudo() {
    if (!confirmarDescarte) { setConfirmarDescarte(true); return; }
    pararRef.current = true;
    await limparSessao();
    definirFotos([]);
    setLancamentos([]);
    setAvisosBanco({});
    setErrosLanc({});
    setEtapa('captura');
    setRestaurado(null);
    setMensagem(null);
    setConfirmarDescarte(false);
    jaDesmarcadosRef.current.clear();
  }

  // ---------- números da tela ----------
  const fotosCaptura = fotos.filter(f => !f.usadaEm);
  const nPendentes = fotosCaptura.filter(f => f.status === 'pendente' || f.status === 'processando').length;
  const nLidas = fotosCaptura.filter(f => f.status === 'lida').length;
  const nErros = fotosCaptura.filter(f => f.status === 'erro').length;
  const custoLeva = fotos.reduce((s, f) => s + (f.custoUsd ?? 0), 0);
  const unidadeNome = unidades.find(u => u.id === unidadeId)?.nome ?? unidadeId;

  const naoSalvos = lancamentos.filter(l => !l.salvo);
  const paraSalvar = naoSalvos.filter(l => l.incluir);
  const precisaAtencao = (l: Lancamento) =>
    !l.salvo && (alertasDoLancamento(l).length > 0 || !!avisosBanco[l.id]?.textos.length || !!errosLanc[l.id] || bloqueios(l).length > 0);
  const nAtencao = lancamentos.filter(precisaAtencao).length;
  const visiveis = soAtencao ? lancamentos.filter(precisaAtencao) : lancamentos;
  const comprasAbertas = lancamentos.filter((l): l is LancCompra => l.tipo === 'compra' && !l.salvo);
  const fotoPorId = new Map(fotos.map(f => [f.id, f]));
  const fotoGrande = fotoAberta ? fotoPorId.get(fotoAberta) : null;
  const algumSalvo = lancamentos.some(l => l.salvo);
  const tudoSalvo = lancamentos.length > 0 && naoSalvos.length === 0;

  return (
    <>
      <Header title="Lançamento por Foto" />

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-3xl mx-auto space-y-5">

          {esquemaOk === false && (
            <div className="bg-red-50 border border-red-300 rounded-xl px-4 py-3 text-sm text-red-800 space-y-1">
              <p className="font-semibold flex items-center gap-2"><AlertCircle size={16} /> Falta atualizar o banco de dados</p>
              <p>
                Abra o Supabase → SQL Editor, cole o conteúdo do arquivo <code>supabase/patch_notas_boletos.sql</code> e clique em Run.
                Depois recarregue esta página. Você já pode ler as fotos; só o salvamento fica bloqueado até lá.
              </p>
            </div>
          )}

          <div className="flex items-center gap-3 bg-white rounded-xl border border-gray-200 px-4 py-3">
            <Building2 size={18} className="text-amber-600 flex-shrink-0" />
            <span className="text-sm font-medium text-gray-700">Unidade:</span>
            {unidadeRestrita ? (
              <span className="text-sm font-semibold text-gray-900 flex-1">{unidadeNome}</span>
            ) : (
              <select
                value={unidadeId}
                onChange={e => trocarUnidade(e.target.value)}
                disabled={ocupado || algumSalvo}
                title={algumSalvo ? 'Parte desta leva já foi salva nesta unidade' : undefined}
                className="text-sm font-semibold text-gray-900 bg-transparent border-none outline-none flex-1"
              >
                {unidades.map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
              </select>
            )}
          </div>

          {restaurado && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-sm text-blue-800 flex flex-wrap items-center gap-2">
              <span className="flex-1">
                Continuando de onde parou: {restaurado.fotos > 0 && `${restaurado.fotos} foto${restaurado.fotos > 1 ? 's' : ''}`}
                {restaurado.fotos > 0 && restaurado.lancs > 0 && ' e '}
                {restaurado.lancs > 0 && `${restaurado.lancs} lançamento${restaurado.lancs > 1 ? 's' : ''} para revisar`}.
              </span>
              <button onClick={() => setRestaurado(null)} className="text-xs font-semibold text-blue-700">OK</button>
            </div>
          )}

          {mensagem && (
            <div className={`rounded-xl px-4 py-3 flex items-start gap-2 border ${mensagem.tipo === 'erro' ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-800'}`}>
              {mensagem.tipo === 'erro' ? <AlertCircle size={16} className="flex-shrink-0 mt-0.5" /> : <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" />}
              <p className="text-sm flex-1">{mensagem.texto}</p>
              <button onClick={() => setMensagem(null)} aria-label="Fechar aviso"><X size={14} /></button>
            </div>
          )}

          {!carregado ? (
            <div className="text-center py-10 text-gray-400"><Loader2 className="animate-spin mx-auto" /></div>
          ) : etapa === 'captura' ? (
            <>
              <div className="bg-white rounded-2xl border-2 border-dashed border-amber-300 p-6 text-center space-y-4">
                <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={adicionarArquivos} className="hidden" />
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">Fotos de comprovantes</h3>
                  <p className="text-sm text-gray-500 mt-1">
                    Para despesas, mande a foto da <b>nota</b> e a foto do <b>boleto</b> — o sistema junta as duas sozinho.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2 text-xs">
                  <span className="text-gray-500">As próximas fotos são:</span>
                  <BotaoTipo ativo={tipoNovas === 'entrada'} tipo="entrada" onClick={() => setTipoNovas('entrada')} />
                  <BotaoTipo ativo={tipoNovas === 'despesa'} tipo="despesa" onClick={() => setTipoNovas('despesa')} />
                </div>
                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <button
                    onClick={() => cameraRef.current?.click()}
                    className="inline-flex items-center justify-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold px-6 py-3 rounded-xl text-sm"
                  >
                    <Camera size={18} /> Tirar Foto
                  </button>
                  <label className="inline-flex items-center justify-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold px-6 py-3 rounded-xl text-sm cursor-pointer">
                    <Upload size={18} /> Escolher da Galeria (várias)
                    <input type="file" accept="image/*" multiple onChange={adicionarArquivos} className="hidden" />
                  </label>
                </div>
              </div>

              {naoSalvos.length > 0 && (
                <button
                  onClick={() => setEtapa('revisao')}
                  className="w-full flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-4 py-3 text-sm font-semibold"
                >
                  <span>{naoSalvos.length} lançamento{naoSalvos.length > 1 ? 's' : ''} esperando revisão</span>
                  <ArrowRight size={16} />
                </button>
              )}

              {fotosCaptura.length > 0 && (
                <div className="space-y-3">
                  <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-semibold text-gray-800">
                        {fotosCaptura.length} foto{fotosCaptura.length > 1 ? 's' : ''} · {nLidas} lida{nLidas === 1 ? '' : 's'}
                        {nErros > 0 && <span className="text-red-600"> · {nErros} com erro</span>}
                      </span>
                      {verConsumoIA && custoLeva > 0 && <span className="text-xs text-gray-400">IA nesta leva: {formatUsd(custoLeva)} (≈ {formatCurrency(custoLeva * cotacao)})</span>}
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-2">
                      <div className="bg-amber-500 h-2 rounded-full transition-all" style={{ width: `${(nLidas / fotosCaptura.length) * 100}%` }} />
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <span className="text-gray-500 self-center">Marcar todas ainda não lidas como:</span>
                      <button onClick={() => marcarTodas('entrada')} disabled={processando} className="px-2.5 py-1 rounded-lg bg-green-50 text-green-700 font-semibold disabled:opacity-40">Entrada</button>
                      <button onClick={() => marcarTodas('despesa')} disabled={processando} className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 font-semibold disabled:opacity-40">Despesa</button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {fotosCaptura.map(foto => (
                      <CartaoFoto
                        key={foto.id}
                        foto={foto}
                        onTipo={t => mudarTipo(foto.id, t)}
                        onRemover={() => removerFoto(foto.id)}
                        onAbrir={() => setFotoAberta(foto.id)}
                        onTentar={() => tentarNovamente(foto.id)}
                      />
                    ))}
                  </div>

                  <div className="sticky bottom-0 bg-gradient-to-t from-gray-50 via-gray-50 to-transparent pt-4 pb-1 space-y-2">
                    {processando ? (
                      <div className="w-full flex items-center justify-center gap-2 bg-amber-100 text-amber-800 font-semibold py-3.5 rounded-xl text-sm text-center px-3">
                        <Loader2 size={18} className="animate-spin flex-shrink-0" /> Lendo fotos… {nLidas} de {fotosCaptura.length}. Deixe esta tela aberta.
                      </div>
                    ) : nPendentes > 0 ? (
                      <button onClick={processarFila} className="w-full flex items-center justify-center gap-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold py-3.5 rounded-xl">
                        <ArrowRight size={18} /> Ler {nPendentes} foto{nPendentes > 1 ? 's' : ''} com a IA
                      </button>
                    ) : null}
                    {!processando && nErros > 0 && (
                      <button onClick={() => tentarNovamente()} className="w-full flex items-center justify-center gap-2 bg-white border border-red-300 text-red-700 font-semibold py-3 rounded-xl">
                        <RefreshCw size={16} /> Tentar de novo as {nErros} com erro
                      </button>
                    )}
                    {!processando && nPendentes === 0 && nLidas > 0 && (
                      <button
                        onClick={montarRevisao}
                        disabled={montando}
                        className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white font-semibold py-3.5 rounded-xl"
                      >
                        {montando ? <Loader2 size={18} className="animate-spin" /> : <ArrowRight size={18} />}
                        Revisar {nLidas} foto{nLidas > 1 ? 's' : ''} lida{nLidas > 1 ? 's' : ''}{nErros > 0 ? ` (sem as ${nErros} com erro)` : ''}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-gray-900">
                  Revisar lançamentos <span className="text-gray-400 font-normal">({lancamentos.length - naoSalvos.length} de {lancamentos.length} salvos)</span>
                </h3>
                <button
                  onClick={() => setEtapa('captura')}
                  disabled={salvando !== null}
                  className="text-xs font-semibold text-amber-700 flex items-center gap-1 disabled:opacity-40"
                >
                  <Plus size={13} /> Adicionar mais fotos
                </button>
              </div>

              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  onClick={() => setSoAtencao(v => !v)}
                  className={`flex items-center gap-1 px-3 py-1.5 rounded-lg font-semibold ${soAtencao ? 'bg-amber-600 text-white' : 'bg-amber-50 text-amber-800'}`}
                >
                  <Filter size={12} /> {soAtencao ? 'Mostrando só os que precisam de atenção (tocar para ver todos)' : `Ver só os que precisam de atenção (${nAtencao})`}
                </button>
                {montando && <span className="flex items-center gap-1 text-gray-500"><Loader2 size={12} className="animate-spin" /> Conferindo com o banco…</span>}
              </div>

              {visiveis.map(l => (
                <CartaoLancamento
                  key={l.id}
                  l={l}
                  fotos={l.fotoIds.map(id => fotoPorId.get(id)).filter((f): f is FotoSalva => !!f)}
                  aviso={avisosBanco[l.id]}
                  erro={errosLanc[l.id]}
                  categorias={categoriasBoleto}
                  compras={comprasAbertas}
                  salvandoAgora={salvandoId === l.id}
                  bloqueado={salvando !== null}
                  onMudar={mudar => atualizarLanc(l.id, mudar)}
                  onAbrirFoto={setFotoAberta}
                  onSalvar={() => salvarLista([l])}
                  onJuntar={compraId => setLancamentos(prev => juntarBoletoNaNota(prev, l.id, compraId))}
                  onSeparar={boletoId => setLancamentos(prev => separarBoletoDaNota(prev, l.id, boletoId))}
                />
              ))}

              {visiveis.length === 0 && (
                <p className="text-sm text-gray-500 text-center py-6">Nada precisa de atenção.</p>
              )}

              <div className="sticky bottom-0 bg-gradient-to-t from-gray-50 via-gray-50 to-transparent pt-4 pb-1 space-y-2">
                {salvando ? (
                  <div className="w-full flex items-center justify-center gap-2 bg-green-100 text-green-800 font-semibold py-3.5 rounded-xl">
                    <Loader2 size={18} className="animate-spin" /> Salvando {Math.min(salvando.feitos + 1, salvando.total)} de {salvando.total}…
                  </div>
                ) : paraSalvar.length > 0 ? (
                  <button
                    onClick={() => salvarLista(paraSalvar)}
                    disabled={!esquemaOk || montando}
                    className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white font-semibold py-3.5 rounded-xl"
                  >
                    <CheckCircle2 size={18} /> Salvar {paraSalvar.length} lançamento{paraSalvar.length === 1 ? '' : 's'} em {unidadeNome}
                  </button>
                ) : tudoSalvo ? (
                  <div className="bg-white border border-green-200 rounded-xl p-4 text-center space-y-3">
                    <p className="text-sm font-semibold text-green-700 flex items-center justify-center gap-2"><CheckCircle2 size={18} /> Tudo desta leva foi salvo!</p>
                    <button onClick={descartarTudo} className="inline-flex items-center gap-2 bg-amber-600 text-white font-semibold px-5 py-2.5 rounded-xl text-sm">
                      <Camera size={16} /> {confirmarDescarte ? 'Toque de novo para começar uma leva nova' : 'Começar nova leva'}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {carregado && (fotos.length > 0 || lancamentos.length > 0) && !(tudoSalvo && etapa === 'revisao') && (
            <div className="text-center">
              <button
                onClick={descartarTudo}
                onBlur={() => setConfirmarDescarte(false)}
                disabled={salvando !== null}
                className={`text-xs inline-flex items-center gap-1 ${confirmarDescarte ? 'text-white bg-red-600 px-3 py-1.5 rounded-lg font-semibold' : 'text-red-500'}`}
              >
                <RotateCcw size={12} />
                {confirmarDescarte ? 'Toque de novo para apagar as fotos e o que ainda não foi salvo' : 'Descartar esta leva'}
              </button>
            </div>
          )}

          {verConsumoIA && <PainelConsumo consumo={consumo} indisponivel={consumoIndisponivel} cotacao={cotacao} onCotacao={alterarCotacao} naFila={nPendentes} />}
        </div>
      </div>

      {fotoGrande && <VisualizadorFoto foto={fotoGrande} onFechar={() => setFotoAberta(null)} />}
    </>
  );
}

// ---------- componentes ----------

function BotaoTipo({ ativo, tipo, onClick, pequeno }: { ativo: boolean; tipo: TipoFoto; onClick: () => void; pequeno?: boolean }) {
  const entrada = tipo === 'entrada';
  const cor = entrada
    ? (ativo ? 'bg-green-100 text-green-700 ring-2 ring-green-500' : 'bg-gray-50 text-gray-400 hover:bg-green-50')
    : (ativo ? 'bg-red-100 text-red-700 ring-2 ring-red-500' : 'bg-gray-50 text-gray-400 hover:bg-red-50');
  return (
    <button onClick={onClick} className={`flex items-center gap-1.5 ${pequeno ? 'px-2 py-1' : 'px-3 py-1.5'} rounded-lg text-xs font-semibold ${cor}`}>
      {entrada ? <TrendingUp size={12} /> : <ShoppingCart size={12} />} {entrada ? 'Entrada' : 'Despesa'}
    </button>
  );
}

function CartaoFoto({ foto, onTipo, onRemover, onAbrir, onTentar }: {
  foto: FotoSalva;
  onTipo: (t: TipoFoto) => void;
  onRemover: () => void;
  onAbrir: () => void;
  onTentar: () => void;
}) {
  const ocupada = foto.status === 'processando';
  return (
    <div className={`bg-white rounded-xl border p-2.5 flex gap-3 ${foto.status === 'erro' ? 'border-red-300' : 'border-gray-200'}`}>
      <button onClick={onAbrir} className="flex-shrink-0" aria-label="Ver foto">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={srcFoto(foto)} alt="Comprovante" className="w-16 h-16 object-cover rounded-lg" />
      </button>
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex gap-1.5">
          <BotaoTipo pequeno ativo={foto.tipo === 'entrada'} tipo="entrada" onClick={() => !ocupada && onTipo('entrada')} />
          <BotaoTipo pequeno ativo={foto.tipo === 'despesa'} tipo="despesa" onClick={() => !ocupada && onTipo('despesa')} />
        </div>
        {foto.status === 'pendente' && <p className="text-[0.6875rem] text-gray-400">Na fila para leitura</p>}
        {foto.status === 'processando' && <p className="text-[0.6875rem] text-amber-700 flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> Lendo…</p>}
        {foto.status === 'lida' && <p className="text-[0.6875rem] text-green-700 truncate">✓ {resumoLeitura(foto.resultado, foto.tipo)}</p>}
        {foto.status === 'erro' && (
          <div className="text-[0.6875rem] text-red-600 space-y-1">
            <p className="line-clamp-2">{foto.erro}</p>
            <button onClick={onTentar} className="font-semibold underline">Tentar de novo</button>
          </div>
        )}
      </div>
      <button onClick={onRemover} disabled={ocupada} aria-label="Remover foto" className="text-gray-300 hover:text-red-500 p-1 self-start disabled:opacity-30">
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function VisualizadorFoto({ foto, onFechar }: { foto: FotoSalva; onFechar: () => void }) {
  const [zoom, setZoom] = useState(false);
  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col" onClick={onFechar}>
      <div className="flex justify-end gap-2 p-3" onClick={e => e.stopPropagation()}>
        <button onClick={() => setZoom(z => !z)} className="text-white text-xs font-semibold bg-white/20 px-3 py-1.5 rounded-lg">
          {zoom ? 'Ajustar à tela' : 'Ampliar'}
        </button>
        <button onClick={onFechar} className="text-white bg-white/20 p-1.5 rounded-lg" aria-label="Fechar"><X size={18} /></button>
      </div>
      <div className="flex-1 overflow-auto" onClick={e => e.stopPropagation()}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={srcFoto(foto)} alt="Comprovante" className={zoom ? 'max-w-none w-[220%]' : 'w-full h-full object-contain'} />
      </div>
    </div>
  );
}

// Campo numérico que aceita vírgula (padrão brasileiro) e só grava ao sair do campo ou apertar Enter.
function CampoNumero({ valor, onSalvar, className, prefixo }: {
  valor: number | null;
  onSalvar: (n: number | null) => void;
  className?: string;
  prefixo?: string;
}) {
  const [texto, setTexto] = useState(valor == null ? '' : String(valor).replace('.', ','));
  const confirmar = () => {
    const n = num(texto);
    if (n !== valor) onSalvar(n);
  };
  return (
    <span className="inline-flex items-center gap-0.5 w-full">
      {prefixo && <span className="text-xs text-gray-500">{prefixo}</span>}
      <input
        type="text"
        inputMode="decimal"
        value={texto}
        onChange={e => setTexto(e.target.value)}
        onBlur={confirmar}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        className={className}
      />
    </span>
  );
}

const campoClasse = 'w-full mt-1 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white';
const rotuloClasse = 'text-[0.6875rem] font-medium text-gray-500 uppercase';

function Alerta({ texto, forte }: { texto: string; forte?: boolean }) {
  return (
    <div className={`flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 border ${forte ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
      <AlertTriangle size={13} className={`flex-shrink-0 mt-0.5 ${forte ? 'text-red-600' : 'text-amber-600'}`} />
      <p className={`text-xs ${forte ? 'text-red-700' : 'text-amber-800'}`}>{texto}</p>
    </div>
  );
}

function CartaoLancamento({
  l, fotos, aviso, erro, categorias, compras, salvandoAgora, bloqueado, onMudar, onAbrirFoto, onSalvar, onJuntar, onSeparar,
}: {
  l: Lancamento;
  fotos: FotoSalva[];
  aviso?: AvisoBanco;
  erro?: string;
  categorias: CategoriaBoleto[];
  compras: LancCompra[];
  salvandoAgora: boolean;
  bloqueado: boolean;
  onMudar: (mudar: (l: Lancamento) => Lancamento) => void;
  onAbrirFoto: (id: string) => void;
  onSalvar: () => void;
  onJuntar: (compraId: string) => void;
  onSeparar: (boletoId: string) => void;
}) {
  const alertas = l.salvo ? [] : alertasDoLancamento(l);
  const travas = l.salvo ? [] : bloqueios(l);
  const { verConsumoIA } = usePermissoes();
  const custo = fotos.reduce((s, f) => s + (f.custoUsd ?? 0), 0);

  let selo: React.ReactNode;
  let titulo = '';
  if (l.tipo === 'faturamento') {
    selo = <span className="text-[0.6875rem] font-semibold text-green-700 bg-green-100 px-2 py-0.5 rounded">ENTRADA</span>;
    titulo = `Faturamento ${fmtData(l.data)} · ${formatCurrency(l.valor)}`;
  } else if (l.tipo === 'compra') {
    const nFoto = l.boletos.filter(b => b.origem === 'foto').length;
    const nNotas = 1 + (l.notas_extras?.length ?? 0);
    const rotulo = l.complementoDe ? 'FOLHA NOVA → NOTA JÁ LANÇADA'
      : nNotas > 1 ? `${nNotas} NOTAS + ${nFoto || l.boletos.length} BOLETO${(nFoto || l.boletos.length) > 1 ? 'S' : ''}`
      : nFoto > 0 ? `NOTA${(l.folhas ?? 1) > 1 ? ` (${l.folhas} FOLHAS)` : ''} + ${nFoto} BOLETO${nFoto > 1 ? 'S' : ''}`
      : l.boletos.some(b => b.existente && !b.ignorarExistente) ? 'NOTA + BOLETO JÁ LANÇADO'
      : l.boletos[0]?.origem === 'duplicata' ? `NOTA · ${l.boletos.length} PARCELA${l.boletos.length > 1 ? 'S' : ''} (SEM FOTO DO BOLETO)`
      : 'NOTA · PAGA À VISTA';
    selo = <span className="text-[0.6875rem] font-semibold text-red-700 bg-red-100 px-2 py-0.5 rounded">{rotulo}</span>;
    const nfs = [l.numero_nota, ...(l.notas_extras ?? [])].filter(Boolean).join(' + ');
    titulo = l.complementoDe
      ? `${l.fornecedor || 'Sem fornecedor'}${nfs ? ` · NF ${nfs}` : ''} · +${l.itens.length} produto${l.itens.length > 1 ? 's' : ''} (${formatCurrency(somaItens(l.itens))})`
      : `${l.fornecedor || 'Sem fornecedor'}${nfs ? ` · NF ${nfs}` : ''} · ${formatCurrency(l.valor_total)}`;
  } else {
    const completa = l.boleto.existente && !l.boleto.ignorarExistente;
    selo = <span className="text-[0.6875rem] font-semibold text-purple-700 bg-purple-100 px-2 py-0.5 rounded">{completa ? 'BOLETO → COMPLETA NOTA JÁ LANÇADA' : 'BOLETO (SEM NOTA)'}</span>;
    titulo = `${l.fornecedor || 'Sem fornecedor'} · venc. ${fmtData(l.boleto.vencimento)} · ${formatCurrency(l.boleto.valor)}`;
  }

  return (
    <div className={`bg-white rounded-xl border overflow-hidden ${l.salvo ? 'border-green-200' : erro ? 'border-red-300' : l.incluir ? 'border-gray-200' : 'border-gray-100 opacity-60'}`}>
      <div className="flex items-start gap-3 px-4 py-3 border-b border-gray-100">
        <div className="flex -space-x-2 flex-shrink-0">
          {fotos.slice(0, 3).map(f => (
            <button key={f.id} onClick={() => onAbrirFoto(f.id)} aria-label="Ver foto">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={srcFoto(f)} alt="Foto" className="w-11 h-11 object-cover rounded-lg ring-2 ring-white" />
            </button>
          ))}
        </div>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">{selo}</div>
          <p className="text-sm font-semibold text-gray-800 truncate">{titulo}</p>
          {verConsumoIA && custo > 0 && <p className="text-[0.625rem] text-gray-400">Leitura IA: {formatUsd(custo)}</p>}
        </div>
        {l.salvo ? (
          <span className="flex items-center gap-1 text-xs font-semibold text-green-700"><CheckCircle2 size={14} /> Salvo</span>
        ) : (
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={l.incluir}
              disabled={bloqueado}
              onChange={() => onMudar(x => ({ ...x, incluir: !x.incluir }))}
              className="accent-amber-600 w-4 h-4"
            />
            <span className="text-xs text-gray-500">Incluir</span>
          </label>
        )}
      </div>

      {!l.salvo && (erro || !!aviso?.textos.length || alertas.length > 0) && (
        <div className="px-4 pt-3 space-y-1.5">
          {erro && <Alerta forte texto={erro} />}
          {aviso?.textos.map(t => <Alerta key={t} texto={t} forte={aviso.duplicado} />)}
          {alertas.map(a => <Alerta key={a} texto={a} />)}
        </div>
      )}

      {!l.salvo && l.incluir && (
        <div className="px-4 py-3 space-y-3">
          {l.tipo === 'faturamento' && <EdicaoFaturamento l={l} onMudar={onMudar} />}
          {l.tipo === 'compra' && <EdicaoCompra l={l} categorias={categorias} onMudar={onMudar} onSeparar={onSeparar} />}
          {l.tipo === 'boleto' && <EdicaoBoleto l={l} categorias={categorias} compras={compras} onMudar={onMudar} onJuntar={onJuntar} />}

          {l.observacoes && <p className="text-xs text-gray-500 bg-gray-50 rounded-lg px-3 py-2">{l.observacoes}</p>}

          <div className="flex items-center justify-end gap-2 pt-1">
            {travas.length > 0 && <span className="text-[0.6875rem] text-red-600 flex-1">Falta corrigir: {travas.join(', ')}</span>}
            <button
              onClick={onSalvar}
              disabled={bloqueado || travas.length > 0}
              className="inline-flex items-center gap-1.5 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white text-xs font-semibold px-3.5 py-2 rounded-lg"
            >
              {salvandoAgora ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Salvar este
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const NOMES_MEIOS: Record<string, string> = {
  pix: 'Pix', debito: 'Débito', visa: 'Visa', mastercard: 'Mastercard', elo: 'Elo', dinheiro: 'Dinheiro',
};

function EdicaoFaturamento({ l, onMudar }: { l: LancFaturamento; onMudar: (m: (l: Lancamento) => Lancamento) => void }) {
  const mudar = (patch: Partial<LancFaturamento>) => onMudar(x => ({ ...(x as LancFaturamento), ...patch }));
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={rotuloClasse}>Data</label>
          <input type="date" value={l.data} onChange={e => mudar({ data: e.target.value })} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Total</label>
          <CampoNumero key={`v-${l.valor}`} valor={l.valor} onSalvar={n => mudar({ valor: n ?? 0 })} className={`${campoClasse} font-semibold text-green-700`} />
        </div>
      </div>
      <div>
        <label className={rotuloClasse}>Meios de pagamento</label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1">
          {Object.entries(l.meios).map(([k, v]) => (
            <div key={k}>
              <span className="text-[0.625rem] text-gray-500 block">{NOMES_MEIOS[k] ?? k}</span>
              <CampoNumero
                key={`${k}-${v}`}
                valor={v}
                onSalvar={n => mudar({ meios: { ...l.meios, [k]: n ?? 0 } })}
                className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-800"
              />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function SeletorCategoria({ categoria, sub, categorias, onMudar }: {
  categoria: string;
  sub: string;
  categorias: CategoriaBoleto[];
  onMudar: (categoria: string, sub: string) => void;
}) {
  const subs = categorias.find(c => c.nome === categoria)?.subcategorias ?? [];
  return (
    <>
      <div>
        <label className={rotuloClasse}>Categoria</label>
        <select
          value={categoria}
          onChange={e => onMudar(e.target.value, categorias.find(c => c.nome === e.target.value)?.subcategorias?.[0] ?? '')}
          className={campoClasse}
        >
          {!categorias.some(c => c.nome === categoria) && <option value={categoria}>{categoria}</option>}
          {categorias.map(c => <option key={c.nome} value={c.nome}>{c.nome}</option>)}
        </select>
      </div>
      <div>
        <label className={rotuloClasse}>Subcategoria</label>
        <select value={sub} onChange={e => onMudar(categoria, e.target.value)} className={campoClasse}>
          <option value="">—</option>
          {subs.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
    </>
  );
}

function LinhaItem({ item, onMudar }: { item: ItemNota; onMudar: (patch: Partial<ItemNota>) => void }) {
  const vermelho = 'border-red-400 text-red-700 bg-red-50 font-semibold';
  const normal = 'border-gray-200 text-gray-800 bg-white';
  return (
    <div className={`rounded-lg px-3 py-2 space-y-1.5 ${item.conferir ? 'bg-red-50 ring-1 ring-red-300' : 'bg-gray-50'}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-gray-800 truncate">{item.produto}</p>
        <span className={`text-sm font-semibold flex-shrink-0 ${item.ajusteCampo === 'valor_total' ? 'text-red-700' : 'text-gray-800'}`}>{formatCurrency(item.valor_total)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.6875rem] text-gray-500">
        <label className="flex items-center gap-1">
          Qtd
          <span className="w-16">
            <CampoNumero
              key={`q-${item.quantidade}`}
              valor={item.quantidade}
              onSalvar={n => onMudar({ quantidade: n })}
              className={`w-16 border rounded px-1.5 py-1 text-xs text-right ${item.ajusteCampo === 'quantidade' ? vermelho : normal}`}
            />
          </span>
          {item.unidade}
        </label>
        <label className="flex items-center gap-1">
          × R$
          <span className="w-20">
            <CampoNumero
              key={`u-${item.valor_unitario}`}
              valor={item.valor_unitario}
              onSalvar={n => onMudar({ valor_unitario: n })}
              className={`w-20 border rounded px-1.5 py-1 text-xs text-right ${item.ajusteCampo === 'valor_unitario' ? vermelho : normal}`}
            />
          </span>
        </label>
        <span>· {item.categoria}</span>
      </div>
      {item.ajuste && (
        <p className="text-[0.6875rem] font-semibold text-red-600">{item.conferir ? '⚠ ' : '✎ Ajustado: '}{item.ajuste}</p>
      )}
    </div>
  );
}

function LinhaBoleto({ b, podeSeparar, onMudar, onSeparar }: {
  b: BoletoLanc;
  podeSeparar: boolean;
  onMudar: (patch: Partial<BoletoLanc>) => void;
  onSeparar?: () => void;
}) {
  const info = analisarCodigo(b.codigo);
  const completando = b.existente && !b.ignorarExistente;
  const origem = b.origem === 'foto' ? 'Boleto (foto)' : b.origem === 'duplicata' ? 'Parcela da nota' : 'À vista / pago na compra';
  return (
    <div className="border border-gray-200 rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.6875rem] font-semibold text-gray-600 flex items-center gap-1"><Receipt size={12} /> {origem}</span>
        {podeSeparar && onSeparar && (
          <button onClick={onSeparar} className="text-[0.6875rem] text-gray-500 hover:text-red-600 flex items-center gap-1">
            <Unlink size={11} /> Não é desta nota
          </button>
        )}
      </div>
      {completando && (
        <div className="text-[0.6875rem] text-purple-700 bg-purple-50 rounded px-2 py-1 flex flex-wrap items-center gap-2">
          <span className="flex-1">Já lançado no sistema: {b.existente!.descricao}</span>
          <button onClick={() => onMudar({ ignorarExistente: true })} className="underline">Lançar como boleto novo</button>
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div>
          <label className={rotuloClasse}>Valor</label>
          <CampoNumero key={`bv-${b.valor}`} valor={b.valor} onSalvar={n => onMudar({ valor: n ?? 0 })} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Vencimento</label>
          <input type="date" value={b.vencimento} onChange={e => onMudar({ vencimento: e.target.value })} className={campoClasse} />
        </div>
        <div className="col-span-2">
          <label className={rotuloClasse}>Situação</label>
          <div className="flex gap-1.5 mt-1">
            {(['pendente', 'pago'] as const).map(s => (
              <button
                key={s}
                onClick={() => onMudar({ status: s })}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold ${b.status === s ? (s === 'pago' ? 'bg-green-600 text-white' : 'bg-amber-500 text-white') : 'bg-gray-100 text-gray-500'}`}
              >
                {s === 'pago' ? 'Já pago' : 'A pagar'}
              </button>
            ))}
          </div>
        </div>
      </div>
      {(b.origem === 'foto' || b.codigo) && (
        <div>
          <label className={rotuloClasse}>Código de barras (linha digitável)</label>
          <input
            type="text"
            inputMode="numeric"
            value={b.codigo}
            onChange={e => onMudar({ codigo: e.target.value.replace(/\D/g, '') })}
            className={`${campoClasse} font-mono text-xs`}
          />
          {info && (
            <p className={`text-[0.6875rem] mt-1 ${info.valido ? 'text-green-700' : 'text-red-600'}`}>
              {info.valido ? '✓ Código confere' : '✗ Código não confere — algum dígito foi lido errado, compare com a foto'}
              {info.valido && <span className="text-gray-500"> · {formatarCodigo(info.digitos)}</span>}
            </p>
          )}
        </div>
      )}
      {b.ajuste && <p className="text-[0.6875rem] font-semibold text-red-600">✎ {b.ajuste}</p>}
    </div>
  );
}

function EdicaoCompra({ l, categorias, onMudar, onSeparar }: {
  l: LancCompra;
  categorias: CategoriaBoleto[];
  onMudar: (m: (l: Lancamento) => Lancamento) => void;
  onSeparar: (boletoId: string) => void;
}) {
  const mudar = (f: (c: LancCompra) => Partial<LancCompra>) => onMudar(x => ({ ...(x as LancCompra), ...f(x as LancCompra) }));
  const ehInsumo = l.categoria_boleto === CATEGORIA_INSUMOS;
  const soma = somaItens(l.itens);
  const nAjustes = l.itens.filter(i => i.ajuste && !i.conferir).length;
  const nConferir = l.itens.filter(i => i.conferir).length;

  const mudarTotal = (n: number) => mudar(c => ({
    valor_total: n,
    // Pagamento à vista acompanha o total da nota.
    boletos: c.boletos.length === 1 && c.boletos[0].origem === 'a_vista' ? [{ ...c.boletos[0], valor: n }] : c.boletos,
  }));

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={rotuloClasse}>Data da nota</label>
          <input type="date" value={l.data} onChange={e => mudar(() => ({ data: e.target.value }))} className={campoClasse} />
        </div>
        <div>
          <label className={rotuloClasse}>Nº da nota</label>
          <input type="text" inputMode="numeric" value={l.numero_nota} onChange={e => mudar(() => ({ numero_nota: e.target.value.replace(/\D/g, '') }))} className={campoClasse} />
        </div>
        <div className="col-span-2">
          <label className={rotuloClasse}>Fornecedor</label>
          <input type="text" value={l.fornecedor} onChange={e => mudar(() => ({ fornecedor: e.target.value }))} className={campoClasse} />
        </div>
        <SeletorCategoria
          categoria={l.categoria_boleto}
          sub={l.sub_categoria}
          categorias={categorias}
          onMudar={(categoria, sub) => mudar(() => ({ categoria_boleto: categoria, sub_categoria: sub }))}
        />
      </div>

      {ehInsumo && l.itens.length > 0 && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className={rotuloClasse}><FileText size={11} className="inline -mt-0.5" /> Produtos ({l.itens.length})</label>
            <span className="text-[0.6875rem] font-semibold text-red-600">
              {nAjustes > 0 && `${nAjustes} ajustado${nAjustes > 1 ? 's' : ''} automaticamente`}
              {nAjustes > 0 && nConferir > 0 && ' · '}
              {nConferir > 0 && `${nConferir} para conferir`}
            </span>
          </div>
          <p className="text-[0.6875rem] text-gray-400 mt-0.5">Quantidade × valor unitário foi conferido com o total de cada linha. O que foi corrigido aparece em vermelho.</p>
          <div className="mt-1.5 space-y-1.5">
            {l.itens.map((item, i) => (
              <LinhaItem
                key={i}
                item={item}
                onMudar={patch => mudar(c => ({ itens: c.itens.map((it, j) => (j === i ? editarItem(it, patch) : it)) }))}
              />
            ))}
          </div>
        </div>
      )}
      {!ehInsumo && l.itens.length > 0 && (
        <p className="text-xs text-gray-500">Categoria fora de insumos: os {l.itens.length} produtos lidos não vão para Compras, só o boleto.</p>
      )}

      {l.complementoDe ? (
        <div className="space-y-2 pt-2 border-t border-gray-100">
          <p className="text-xs text-gray-600">Estes produtos entram na nota já lançada ({l.complementoDe.descricao}). Nenhum boleto novo será criado{l.boletos.some(b => !b.existente) ? ', exceto os boletos abaixo que ainda não estão no sistema' : ''}.</p>
          {l.boletos.map(b => (
            <LinhaBoleto
              key={b.id}
              b={b}
              podeSeparar={false}
              onSeparar={() => {}}
              onMudar={patch => mudar(c => ({ boletos: c.boletos.map(x => (x.id === b.id ? { ...x, ...patch } : x)) }))}
            />
          ))}
        </div>
      ) : (
      <>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100">
        <span className="text-xs text-gray-500">
          Total da nota
          {ehInsumo && l.itens.length > 0 && Math.abs(soma - l.valor_total) > 0.05 && (
            <button onClick={() => mudarTotal(soma)} className="ml-2 text-amber-700 underline">usar soma dos produtos ({formatCurrency(soma)})</button>
          )}
        </span>
        <span className="w-32">
          <CampoNumero
            key={`t-${l.valor_total}`}
            valor={l.valor_total}
            onSalvar={n => mudarTotal(n ?? 0)}
            prefixo="R$"
            className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm font-bold text-red-700 text-right"
          />
        </span>
      </div>

      <div className="space-y-2">
        <label className={rotuloClasse}>Pagamento (vai para Gestão de Boletos)</label>
        {l.boletos.map(b => (
          <LinhaBoleto
            key={b.id}
            b={b}
            podeSeparar={b.origem === 'foto'}
            onSeparar={() => onSeparar(b.id)}
            onMudar={patch => mudar(c => ({ boletos: c.boletos.map(x => (x.id === b.id ? { ...x, ...patch } : x)) }))}
          />
        ))}
      </div>
      </>
      )}
    </>
  );
}

function EdicaoBoleto({ l, categorias, compras, onMudar, onJuntar }: {
  l: LancBoleto;
  categorias: CategoriaBoleto[];
  compras: LancCompra[];
  onMudar: (m: (l: Lancamento) => Lancamento) => void;
  onJuntar: (compraId: string) => void;
}) {
  const mudar = (patch: Partial<LancBoleto>) => onMudar(x => ({ ...(x as LancBoleto), ...patch }));
  const completando = l.boleto.existente && !l.boleto.ignorarExistente;
  return (
    <>
      {compras.length > 0 && !completando && (
        <div className="bg-purple-50 border border-purple-200 rounded-lg px-3 py-2 text-xs text-purple-800 space-y-1">
          <p className="flex items-center gap-1 font-semibold"><Link2 size={12} /> Este boleto é de alguma nota desta leva?</p>
          <select
            value=""
            onChange={e => e.target.value && onJuntar(e.target.value)}
            className="w-full border border-purple-200 rounded-lg px-2 py-1.5 bg-white text-xs"
          >
            <option value="">Escolher a nota…</option>
            {compras.map(c => (
              <option key={c.id} value={c.id}>
                {c.fornecedor || 'Sem fornecedor'}{c.numero_nota ? ` · NF ${c.numero_nota}` : ''} · {fmtData(c.data)} · {formatCurrency(c.valor_total)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className={rotuloClasse}>Fornecedor / beneficiário</label>
          <input type="text" value={l.fornecedor} onChange={e => mudar({ fornecedor: e.target.value })} className={campoClasse} />
        </div>
        <SeletorCategoria
          categoria={l.categoria_boleto}
          sub={l.sub_categoria}
          categorias={categorias}
          onMudar={(categoria, sub) => mudar({ categoria_boleto: categoria, sub_categoria: sub })}
        />
      </div>
      <LinhaBoleto
        b={l.boleto}
        podeSeparar={false}
        onMudar={patch => onMudar(x => ({ ...(x as LancBoleto), boleto: { ...(x as LancBoleto).boleto, ...patch } }))}
      />
    </>
  );
}

function PainelConsumo({ consumo, indisponivel, cotacao, onCotacao, naFila }: {
  consumo: ConsumoMes | null;
  naFila: number;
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
  // Estimativa: média real do mês quando já há 5+ leituras; senão o valor de referência dos testes.
  const custoPorFoto = consumo && consumo.fotos.n >= 5 ? mediaFoto : CUSTO_REF_FOTO;

  return (
    <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">Consumo de IA — {mes}</h3>
        <span className="text-[0.6875rem] text-gray-400">Claude Sonnet 4.6</span>
      </div>
      {indisponivel ? (
        <p className="text-xs text-gray-500">Registro de consumo ainda não ativado. Rode o arquivo <code>supabase/patch_uso_ia.sql</code> no SQL Editor do Supabase.</p>
      ) : !consumo ? (
        <p className="text-xs text-gray-400">Carregando…</p>
      ) : (
        <>
          {linha(`Leituras de foto (${consumo.fotos.n})`, usdBrl(consumo.fotos.custo))}
          {consumo.fotos.n > 0 && linha('Média por foto', usdBrl(mediaFoto))}
          {consumo.insights.n > 0 && linha(`Insights Financeiros (${consumo.insights.n})`, usdBrl(consumo.insights.custo))}
          <div className="border-t border-gray-100 pt-2">{linha('Total do mês', usdBrl(total))}</div>
        </>
      )}
      <div className="border-t border-gray-100 pt-2 space-y-1">
        <p className="text-[0.6875rem] font-semibold text-gray-500">Estimativa</p>
        {naFila > 0 && linha(`Fotos na fila (${naFila})`, `≈ ${usdBrl(naFila * custoPorFoto)}`)}
        {linha('100 fotos', `≈ ${usdBrl(100 * custoPorFoto)}`)}
        <p className="text-[0.625rem] text-gray-400">
          {consumo && consumo.fotos.n >= 5
            ? 'Pela média real das leituras deste mês.'
            : 'Valor de referência; passa a usar a média real depois de 5 leituras no mês.'}
          {' '}Notas com muitos itens custam mais que boletos.
        </p>
      </div>
      <label className="flex items-center justify-end gap-2 text-[0.6875rem] text-gray-400">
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
