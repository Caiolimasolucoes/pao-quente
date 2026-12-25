'use client';

import { useSyncExternalStore } from 'react';
import { CHAVE_LETRA, TAMANHOS_LETRA } from '@/lib/tamanho-letra';

const EVENTO = 'pq-tamanho-letra';

function assinar(avisar: () => void) {
  window.addEventListener(EVENTO, avisar);
  return () => window.removeEventListener(EVENTO, avisar);
}
const lerAtual = () => parseInt(document.documentElement.style.fontSize, 10) || 100;

function aplicar(pct: number) {
  document.documentElement.style.fontSize = pct === 100 ? '' : `${pct}%`;
  try { localStorage.setItem(CHAVE_LETRA, String(pct)); } catch { /* aparelho sem armazenamento: vale só agora */ }
  window.dispatchEvent(new Event(EVENTO));
}

/** Escolha do tamanho da letra (menu lateral). */
export default function TamanhoLetra() {
  const atual = useSyncExternalStore(assinar, lerAtual, () => 100);
  return (
    <div>
      <p className="text-amber-100/80 text-xs font-medium mb-1.5">
        Tamanho da letra: <span className="text-white">{TAMANHOS_LETRA.find(t => t.pct === atual)?.nome ?? 'Normal'}</span>
      </p>
      <div className="grid grid-cols-4 gap-1" role="group" aria-label="Tamanho da letra">
        {TAMANHOS_LETRA.map((t, i) => (
          <button
            key={t.pct}
            onClick={() => aplicar(t.pct)}
            aria-label={`Letra ${t.nome.toLowerCase()}`}
            aria-pressed={atual === t.pct}
            className={`h-11 rounded-lg font-bold leading-none transition-colors ${
              atual === t.pct ? 'bg-amber-600 text-white' : 'bg-white/10 text-amber-100 hover:bg-white/20'
            }`}
            style={{ fontSize: 14 + i * 4 }}
          >
            A
          </button>
        ))}
      </div>
    </div>
  );
}
