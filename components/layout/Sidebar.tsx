'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard, TrendingUp, BarChart3, ShoppingCart, FileText,
  Lightbulb, FolderOpen, Users, RotateCcw, LogOut, X, Camera,
} from 'lucide-react';
import { usePermissoes } from '@/contexts/PermissoesContext';
import { useSidebar } from '@/contexts/SidebarContext';
import { createClient } from '@/lib/supabase/client';
import TamanhoLetra from '@/components/layout/TamanhoLetra';
import { abaDoCaminho, paginaInicial } from '@/lib/permissoes';

export const navItems = [
  { href: '/dashboard',             label: 'Resumo',                icon: LayoutDashboard, exact: true },
  { href: '/dashboard/faturamento', label: 'Faturamento / Demanda', icon: TrendingUp },
  { href: '/dashboard/indicadores', label: 'Indicadores',           icon: BarChart3 },
  { href: '/dashboard/compras',     label: 'Gestão de Compras',     icon: ShoppingCart },
  { href: '/dashboard/boletos',     label: 'Gestão de Boletos',     icon: FileText },
  { href: '/dashboard/insights',          label: 'Insights Financeiros',  icon: Lightbulb },
  { href: '/dashboard/lancamento-fotos', label: 'Lançamento por Foto',   icon: Camera },
  { href: '/dashboard/cadastros',        label: 'Cadastros',             icon: FolderOpen },
  { href: '/dashboard/usuarios',    label: 'Usuários e Permissões', icon: Users },
];

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { usuarioLogado, abasVisiveis, simulandoComo, resetarAdmin } = usePermissoes();
  const { open, close } = useSidebar();

  // Reforço do bloqueio do servidor (proxy.ts): aba não liberada → tela inicial do usuário.
  // Também vale ao simular o acesso de um colaborador.
  useEffect(() => {
    if (!usuarioLogado && !simulandoComo) return; // permissões ainda não carregadas
    const aba = abaDoCaminho(pathname);
    const inicio = paginaInicial(abasVisiveis);
    if (aba && inicio && !abasVisiveis.includes(aba)) router.replace(inicio);
  }, [pathname, abasVisiveis, usuarioLogado, simulandoComo, router]);

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  function handleNav() {
    close();
  }

  const itensFiltrados = navItems.filter((item) => abasVisiveis.includes(item.href));

  function isActive(item: (typeof navItems)[0]) {
    if (item.exact) return pathname === item.href;
    return pathname.startsWith(item.href);
  }

  const sidebarContent = (
    <aside
      className="w-64 max-w-[88vw] h-full flex flex-col flex-shrink-0"
      style={{ backgroundColor: '#2D1200' }}
    >
      {/* Logo + close button (mobile) */}
      <div className="h-16 flex items-center px-4 border-b border-white/10 flex-shrink-0">
        <div className="flex items-center gap-3 flex-1">
          <div className="w-9 h-9 rounded-lg overflow-hidden flex-shrink-0 bg-amber-600 flex items-center justify-center">
            <Image
              src="/logo.jpg"
              alt="Pão Quente"
              width={36}
              height={36}
              className="object-cover w-full h-full"
              onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
            />
          </div>
          <div>
            <p className="text-white font-bold text-sm leading-tight">Pão Quente</p>
            <p className="text-amber-400 text-xs">Gestão Financeira</p>
          </div>
        </div>
        <button
          onClick={close}
          className="lg:hidden text-white/60 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
          aria-label="Fechar menu"
        >
          <X size={20} />
        </button>
      </div>

      {/* Banner de simulação */}
      {simulandoComo && (
        <div className="mx-3 mt-3 px-3 py-2 bg-blue-600/30 border border-blue-400/30 rounded-lg flex-shrink-0">
          <p className="text-blue-200 text-xs font-medium leading-tight">Simulando acesso</p>
          <p className="text-white text-xs font-semibold truncate">{simulandoComo}</p>
        </div>
      )}

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {itensFiltrados.map((item) => {
          const Icon = item.icon;
          const active = isActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={handleNav}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                active
                  ? 'bg-amber-600 text-white'
                  : 'text-amber-100/70 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon size={17} className="flex-shrink-0" />
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="p-4 border-t border-white/10 space-y-3 flex-shrink-0">
        <TamanhoLetra />
        {simulandoComo && (
          <button
            onClick={resetarAdmin}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-blue-200 hover:text-white bg-blue-600/20 hover:bg-blue-600/40 rounded-lg transition-colors"
          >
            <RotateCcw size={11} /> Restaurar acesso de Administrador
          </button>
        )}
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-amber-600 flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
            {(simulandoComo ?? usuarioLogado?.nome ?? '?')
              .split(' ').slice(0, 2).map((n: string) => n[0]).join('').toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-white text-xs font-medium truncate">
              {simulandoComo ?? usuarioLogado?.nome ?? '…'}
            </p>
            <p className="text-amber-400/70 text-xs truncate">
              {simulandoComo ? 'Simulação' : (usuarioLogado?.perfil ?? '…')}
            </p>
          </div>
          <button
            onClick={handleLogout}
            title="Sair"
            className="text-amber-400/50 hover:text-white transition-colors flex-shrink-0"
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop: sempre visível */}
      <div className="hidden lg:flex flex-shrink-0 h-full">
        {sidebarContent}
      </div>

      {/* Mobile: overlay + drawer */}
      {open && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={close}
          aria-hidden
        />
      )}
      <div
        className={`fixed inset-y-0 left-0 z-50 lg:hidden transition-transform duration-300 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {sidebarContent}
      </div>
    </>
  );
}
