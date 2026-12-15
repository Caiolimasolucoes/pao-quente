// Regras de acesso usadas tanto no servidor (proxy.ts) quanto nas telas.

export const TODAS_ABAS = [
  '/dashboard',
  '/dashboard/faturamento',
  '/dashboard/indicadores',
  '/dashboard/compras',
  '/dashboard/boletos',
  '/dashboard/insights',
  '/dashboard/lancamento-fotos',
  '/dashboard/cadastros',
  '/dashboard/usuarios',
];

export const ABAS_POR_PERFIL: Record<string, string[]> = {
  'Administrador':      TODAS_ABAS,
  'Gestor Financeiro':  TODAS_ABAS.filter(a => a !== '/dashboard/usuarios'),
  'Operacional':        ['/dashboard', '/dashboard/faturamento', '/dashboard/compras', '/dashboard/lancamento-fotos', '/dashboard/cadastros'],
  'Visualizador':       TODAS_ABAS.filter(a => !['/dashboard/usuarios', '/dashboard/cadastros'].includes(a)),
};

interface MetadadosAcesso { abas_permitidas?: unknown; ver_consumo_ia?: unknown }

/**
 * Abas que o usuário pode abrir.
 * - Sem linha em `perfis` (dono do sistema) → todas.
 * - Administrador → todas (não perde abas novas nem se tranca para fora).
 * - Demais → as abas marcadas em Usuários e Permissões, ou o padrão do perfil.
 */
export function abasDoUsuario(perfil: string | null | undefined, meta: MetadadosAcesso | null | undefined): string[] {
  if (!perfil || perfil === 'Administrador') return TODAS_ABAS;
  const salvas = meta?.abas_permitidas;
  if (Array.isArray(salvas)) return salvas.filter((a): a is string => typeof a === 'string');
  return ABAS_POR_PERFIL[perfil] ?? [];
}

/** Ver quanto foi gasto com a IA. Padrão: só o dono e administradores. */
export function podeVerConsumoIA(perfil: string | null | undefined, meta: MetadadosAcesso | null | undefined): boolean {
  if (!perfil) return true;
  if (typeof meta?.ver_consumo_ia === 'boolean') return meta.ver_consumo_ia;
  return perfil === 'Administrador';
}

/** A qual aba pertence um endereço (ex.: /dashboard/compras/123 → /dashboard/compras). */
export function abaDoCaminho(caminho: string): string | null {
  if (caminho === '/dashboard' || caminho === '/dashboard/') return '/dashboard';
  return TODAS_ABAS.find(a => a !== '/dashboard' && (caminho === a || caminho.startsWith(`${a}/`))) ?? null;
}

/** Tela que abre logo após o login: o Resumo se ele tiver acesso; senão a primeira aba liberada. */
export function paginaInicial(abas: string[]): string | null {
  if (abas.includes('/dashboard')) return '/dashboard';
  return TODAS_ABAS.find(a => abas.includes(a)) ?? null;
}
