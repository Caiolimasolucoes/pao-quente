import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { abasDoUsuario, abaDoCaminho, paginaInicial } from '@/lib/permissoes';

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll(); },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();
  const caminho = request.nextUrl.pathname;

  // Redireciona mantendo os cookies de sessão renovados nesta requisição.
  const redirecionar = (destino: string) => {
    const url = request.nextUrl.clone();
    url.pathname = destino;
    url.search = '';
    const resp = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach(c => resp.cookies.set(c));
    return resp;
  };

  // Não logado tentando abrir o sistema → login
  if (!user) {
    return caminho.startsWith('/dashboard') ? redirecionar('/login') : supabaseResponse;
  }

  // Logado: descobre quais abas ele pode abrir (perfil no banco + abas marcadas no cadastro)
  const { data: perfil } = await supabaseAdmin
    .from('perfis')
    .select('perfil')
    .eq('id', user.id)
    .maybeSingle();
  const abas = abasDoUsuario(perfil?.perfil, user.user_metadata);
  const inicio = paginaInicial(abas);

  // Já logado abrindo a tela de login → vai direto para a tela inicial dele
  if (caminho === '/login') {
    return inicio ? redirecionar(inicio) : supabaseResponse;
  }

  // Nenhuma aba liberada → não entra no sistema
  if (!inicio) return redirecionar('/login');

  // Tela não liberada para ele (inclui o Resumo) → manda para a tela inicial dele
  const aba = abaDoCaminho(caminho);
  if (aba && !abas.includes(aba) && inicio !== caminho) {
    return redirecionar(inicio);
  }

  return supabaseResponse;
}

export const config = {
  matcher: ['/dashboard/:path*', '/login'],
};
