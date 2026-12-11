// Guarda as fotos e a revisão no próprio aparelho (IndexedDB), para não perder nada
// se a página recarregar, a bateria acabar ou o celular trocar de aplicativo no meio do lote.
import type { Lancamento, RespostaIA, TipoFoto } from './conferencia';

export type StatusFoto = 'pendente' | 'processando' | 'lida' | 'erro';

export interface FotoSalva {
  id: string;
  ordem: number;
  nome: string;
  chave: string;
  hash: string;
  base64: string;
  tipo: TipoFoto;
  status: StatusFoto;
  tentativas: number;
  resultado: RespostaIA | null;
  erro: string | null;
  custoUsd: number | null;
  usadaEm: string | null;
}

export interface MetaSessao {
  etapa: 'captura' | 'revisao';
  unidadeId: string;
  lancamentos: Lancamento[];
  atualizadoEm: number;
}

const BANCO = 'pq-lancamento-fotos';
const VERSAO = 1;

let conexao: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
  if (conexao) return conexao;
  conexao = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível'));
      return;
    }
    const req = indexedDB.open(BANCO, VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('fotos')) db.createObjectStore('fotos', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  conexao.catch(() => { conexao = null; });
  return conexao;
}

function transacao<T>(
  stores: string[],
  modo: IDBTransactionMode,
  acao: (t: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return abrir().then(db => new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(stores, modo);
    const req = acao(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('Transação cancelada'));
  }));
}

export async function salvarFoto(foto: FotoSalva) {
  try {
    await transacao(['fotos'], 'readwrite', t => { t.objectStore('fotos').put(foto); });
  } catch (err) {
    console.warn('[armazenamento] salvarFoto', err);
  }
}

export async function removerFotoSalva(id: string) {
  try {
    await transacao(['fotos'], 'readwrite', t => { t.objectStore('fotos').delete(id); });
  } catch (err) {
    console.warn('[armazenamento] removerFoto', err);
  }
}

export async function salvarMeta(meta: MetaSessao) {
  try {
    await transacao(['meta'], 'readwrite', t => { t.objectStore('meta').put(meta, 'sessao'); });
  } catch (err) {
    console.warn('[armazenamento] salvarMeta', err);
  }
}

export async function carregarSessao(): Promise<{ fotos: FotoSalva[]; meta: MetaSessao | null }> {
  try {
    const fotos = (await transacao<FotoSalva[]>(['fotos'], 'readonly', t => t.objectStore('fotos').getAll())) ?? [];
    const meta = (await transacao<MetaSessao>(['meta'], 'readonly', t => t.objectStore('meta').get('sessao'))) ?? null;
    fotos.sort((a, b) => a.ordem - b.ordem);
    // Uma foto que estava "processando" quando a página fechou volta para a fila.
    return { fotos: fotos.map(f => (f.status === 'processando' ? { ...f, status: 'pendente' as const } : f)), meta };
  } catch (err) {
    console.warn('[armazenamento] carregarSessao', err);
    return { fotos: [], meta: null };
  }
}

export async function limparSessao() {
  try {
    await transacao(['fotos', 'meta'], 'readwrite', t => {
      t.objectStore('fotos').clear();
      t.objectStore('meta').clear();
    });
  } catch (err) {
    console.warn('[armazenamento] limparSessao', err);
  }
}

// Impressão digital da foto (FNV-1a) para avisar quando a mesma imagem for adicionada duas vezes.
export function hashTexto(texto: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + texto.length.toString(16);
}
