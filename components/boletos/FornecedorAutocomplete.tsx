'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
import { Plus, Search, Truck, X } from 'lucide-react';

export default function FornecedorAutocomplete({
  value, onChange, fornecedoresDB, fornExtras, onAddFornecedor,
}: {
  value: string; onChange: (v: string) => void;
  fornecedoresDB: { id: string; nome: string; categoria: string }[]; fornExtras: { nome: string; categoria: string }[];
  onAddFornecedor: (nome: string, cat: string) => void;
}) {
  const [query, setQuery]       = useState('');
  const [aberto, setAberto]     = useState(false);
  const [novoMode, setNovoMode] = useState(false);
  const [novoNome, setNovoNome] = useState('');
  const [novaCat, setNovaCat]   = useState('Mercearia');
  const inputRef                = useRef<HTMLInputElement>(null);
  const containerRef            = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setAberto(false);
    }
    document.addEventListener('click', handle);
    return () => document.removeEventListener('click', handle);
  }, []);

  const todos = useMemo(() => [
    ...fornecedoresDB,
    ...fornExtras.map((f, i) => ({ id: `extra-${i}`, nome: f.nome, categoria: f.categoria })),
  ], [fornecedoresDB, fornExtras]);

  const resultados = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return todos.slice(0, 8);
    return todos.filter(f => f.nome.toLowerCase().includes(q)).slice(0, 8);
  }, [query, todos]);

  function handleClear() { onChange(''); setQuery(''); setTimeout(() => inputRef.current?.focus(), 50); }
  function handleAdd() {
    if (!novoNome.trim()) return;
    onAddFornecedor(novoNome.trim(), novaCat);
    onChange(novoNome.trim());
    setNovoMode(false); setAberto(false); setQuery(''); setNovoNome('');
  }

  if (value) {
    return (
      <span className="inline-flex items-center gap-2 bg-amber-50 text-amber-800 border border-amber-200 rounded-lg px-3 py-2 text-sm font-medium">
        <Truck size={14} />{value}
        <button onClick={handleClear} className="ml-1 text-amber-400 hover:text-amber-700"><X size={12} /></button>
      </span>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input ref={inputRef} type="text" placeholder="Digite para buscar o fornecedor…" value={query}
          onChange={e => { setQuery(e.target.value); setAberto(true); setNovoMode(false); }}
          onFocus={() => setAberto(true)}
          className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500" />
      </div>
      {aberto && (
        <div className="absolute z-50 w-full mt-1 bg-white rounded-xl border border-gray-200 shadow-lg overflow-hidden">
          {resultados.length > 0 ? (
            <>
              <ul className="py-1 max-h-44 overflow-y-auto">
                {resultados.map((f, i) => (
                  <li key={i}>
                    <button onClick={e => { e.stopPropagation(); onChange(f.nome); setAberto(false); setQuery(''); }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-amber-50 text-left transition-colors">
                      <Truck size={14} className="text-blue-500 flex-shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-gray-900">{f.nome}</p>
                        <p className="text-xs text-gray-400">{f.categoria}</p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="border-t border-gray-100 px-4 py-2">
                <button onClick={e => { e.stopPropagation(); setNovoMode(true); setAberto(false); setNovoNome(query); }}
                  className="text-xs text-amber-700 font-medium flex items-center gap-1 hover:text-amber-900">
                  <Plus size={12} /> Cadastrar fornecedor
                </button>
              </div>
            </>
          ) : (
            <div className="p-4">
              <p className="text-sm text-gray-500 mb-3">Nenhum resultado para <strong>“{query}”</strong></p>
              <button onClick={e => { e.stopPropagation(); setNovoMode(true); setAberto(false); setNovoNome(query); }}
                className="flex items-center gap-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 px-4 py-2 rounded-lg transition-colors">
                <Plus size={14} /> Cadastrar fornecedor
              </button>
            </div>
          )}
        </div>
      )}
      {novoMode && (
        <div className="mt-2 p-4 bg-blue-50 border border-blue-200 rounded-xl space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-blue-900 flex items-center gap-2"><Truck size={14} /> Novo fornecedor</p>
            <button onClick={() => setNovoMode(false)} className="text-blue-400 hover:text-blue-700"><X size={14} /></button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Nome *</label>
              <input type="text" value={novoNome} onChange={e => setNovoNome(e.target.value)} autoFocus placeholder="Ex: Moinho ABC"
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Categoria</label>
              <select value={novaCat} onChange={e => setNovaCat(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white">
                {['Mercearia','Laticínios','Carnes','Bebidas','Confeitaria','Embalagens'].map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button onClick={handleAdd} disabled={!novoNome.trim()}
              className="px-4 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-50 bg-blue-600 hover:bg-blue-700 transition-colors">
              Cadastrar e selecionar
            </button>
            <button onClick={() => setNovoMode(false)} className="px-3 py-2 text-sm text-gray-600 hover:text-gray-900">Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
