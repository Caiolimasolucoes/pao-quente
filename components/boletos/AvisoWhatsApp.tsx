'use client';

import { useState } from 'react';
import { Copy, MessageCircle } from 'lucide-react';

/** Mostra o texto do aviso (dá para mexer) e abre o WhatsApp com ele pronto. */
export default function AvisoWhatsApp({ textoInicial }: { textoInicial: string }) {
  const [texto, setTexto] = useState(textoInicial);
  const [copiado, setCopiado] = useState(false);

  async function copiar() {
    try { await navigator.clipboard.writeText(texto); } catch { return; }
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2000);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">Confira a mensagem. Ao tocar no botão verde, o WhatsApp abre e você escolhe para quem enviar.</p>
      <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={12} aria-label="Mensagem"
        className="w-full text-sm text-gray-900 border border-gray-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-amber-500" />
      <a href={`https://wa.me/?text=${encodeURIComponent(texto)}`} target="_blank" rel="noopener noreferrer"
        className="w-full min-h-12 flex items-center justify-center gap-2 text-base font-semibold text-white bg-green-600 hover:bg-green-700 rounded-xl">
        <MessageCircle size={20} /> Abrir no WhatsApp
      </a>
      <button onClick={copiar} className="w-full min-h-11 flex items-center justify-center gap-2 text-sm font-semibold text-gray-800 border border-gray-300 rounded-xl hover:bg-gray-50">
        <Copy size={16} /> {copiado ? 'Copiado!' : 'Copiar mensagem'}
      </button>
    </div>
  );
}
