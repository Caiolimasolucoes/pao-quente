'use client';

import { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, Building2, X, Menu, AlertTriangle, Clock } from 'lucide-react';
import { useUnit } from '@/contexts/UnitContext';
import SeletorPeriodo from '@/components/layout/SeletorPeriodo';
import { useSidebar } from '@/contexts/SidebarContext';
import { useNotificacoes } from '@/contexts/NotificacoesContext';
import { usePermissoes } from '@/contexts/PermissoesContext';
import { formatDate } from '@/lib/utils';

interface HeaderProps { title: string; }

export default function Header({ title }: HeaderProps) {
  const { filtroUnidade, setFiltroUnidade, unidades } = useUnit();
  const { toggle } = useSidebar();
  const { notificacoes, totalNaoLidas, marcarLida, marcarTodasLidas } = useNotificacoes();
  const { unidadeRestrita, abasVisiveis } = usePermissoes();
  const router = useRouter();

  // Quando há restrição de unidade, forçar o filtro globalmente
  useEffect(() => {
    if (unidadeRestrita) setFiltroUnidade(unidadeRestrita);
  }, [unidadeRestrita]);

  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notifOpen) return;
    function handle(e: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    }
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [notifOpen]);

  return (
    <header className="h-14 sm:h-16 bg-white border-b border-gray-200 flex items-center px-3 sm:px-6 flex-shrink-0 gap-2 sm:gap-4">
      {/* Hamburger — mobile only */}
      <button
        onClick={toggle}
        className="lg:hidden p-2 -ml-1 text-gray-500 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors flex-shrink-0"
        aria-label="Abrir menu"
      >
        <Menu size={20} />
      </button>

      <h1 className="text-base sm:text-lg font-semibold text-gray-900 flex-1 min-w-0 truncate">{title}</h1>

      <div className="flex items-center gap-1.5 sm:gap-3 ml-auto min-w-0">
        {/* Seletor de unidade */}
        <div className="flex items-center gap-1.5 min-w-0 bg-gray-100 rounded-lg px-2 sm:px-3 py-1.5">
          <Building2 size={14} className="text-gray-500 flex-shrink-0" />
          {unidadeRestrita ? (
            <span className="text-xs sm:text-sm font-medium text-gray-700">
              {unidades.find(u => u.id === unidadeRestrita)?.nome ?? 'Unidade restrita'}
            </span>
          ) : (
            <select
              value={filtroUnidade}
              onChange={(e) => setFiltroUnidade(e.target.value)}
              className="text-xs sm:text-sm font-medium text-gray-700 bg-transparent min-w-0 w-full max-w-[28vw] sm:max-w-none border-none outline-none cursor-pointer"
            >
              <option value="todas">Todas as unidades</option>
              {unidades.map((u) => (
                <option key={u.id} value={u.id}>{u.nome}</option>
              ))}
            </select>
          )}
        </div>

        <SeletorPeriodo />

        {/* Notificações */}
        <div className="relative flex-shrink-0" ref={notifRef}>
          <button
            onClick={() => setNotifOpen((v) => !v)}
            className="relative text-gray-400 hover:text-gray-600 transition-colors p-1"
            aria-label="Notificações"
          >
            <Bell size={18} />
            {totalNaoLidas > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-3.5 bg-red-500 rounded-full text-white text-[0.5625rem] flex items-center justify-center font-bold px-0.5">
                {totalNaoLidas > 9 ? '9+' : totalNaoLidas}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 z-50 bg-white rounded-xl shadow-xl border border-gray-200 max-h-[70dvh] flex flex-col">
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
                <span className="text-sm font-semibold text-gray-900">Notificações</span>
                <div className="flex items-center gap-2">
                  {totalNaoLidas > 0 && (
                    <button onClick={marcarTodasLidas} className="text-[0.625rem] text-amber-700 font-medium hover:text-amber-900">
                      Marcar todas como lidas
                    </button>
                  )}
                  <button onClick={() => setNotifOpen(false)} className="text-gray-400 hover:text-gray-600">
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className="overflow-y-auto flex-1">
                {notificacoes.length === 0 ? (
                  <div className="px-4 py-10 text-center text-gray-400 text-sm">
                    <Bell size={24} className="mx-auto mb-2 opacity-30" />
                    Nenhuma notificação pendente
                  </div>
                ) : (
                  <ul className="divide-y divide-gray-50">
                    {notificacoes.map((n) => (
                      <li
                        key={n.id}
                        onClick={() => {
                          marcarLida(n.id);
                          if (!abasVisiveis.includes('/dashboard/boletos')) return;
                          setNotifOpen(false);
                          router.push(`/dashboard/boletos?boleto=${encodeURIComponent(n.boleto_id)}`);
                        }}
                        className={`px-4 py-3 flex items-start gap-3 cursor-pointer hover:bg-gray-50 transition-colors ${n.lida ? 'opacity-50' : ''}`}
                      >
                        <div className={`mt-0.5 flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center ${n.tipo === 'vencido' ? 'bg-red-100' : 'bg-amber-100'}`}>
                          {n.tipo === 'vencido'
                            ? <AlertTriangle size={14} className="text-red-600" />
                            : <Clock size={14} className="text-amber-600" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            {!n.lida && <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" />}
                            <p className="text-sm font-medium text-gray-900 truncate">{n.titulo}</p>
                          </div>
                          <p className="text-xs text-gray-500 mt-0.5">{n.descricao}</p>
                          <p className="text-[0.625rem] text-gray-400 mt-0.5">Venc. {formatDate(n.vencimento)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {notificacoes.length > 0 && (
                <div className="px-4 py-2.5 border-t border-gray-100 text-[0.625rem] text-gray-400 text-center">
                  {notificacoes.filter(n => n.tipo === 'vencido').length} vencido{notificacoes.filter(n => n.tipo === 'vencido').length !== 1 ? 's' : ''} · {notificacoes.filter(n => n.tipo === 'a_vencer').length} a vencer nos próximos 7 dias
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
