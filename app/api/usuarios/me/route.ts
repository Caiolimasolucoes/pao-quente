import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { podeVerConsumoIA } from '@/lib/permissoes';

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json(null);

  const { data: perfil } = await supabaseAdmin
    .from('perfis')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (!perfil) return NextResponse.json(null);

  // Lê abas_permitidas do user_metadata (não precisa de coluna no banco)
  const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(user.id);
  const meta = authUser?.user?.user_metadata ?? {};
  const abas_permitidas = meta.abas_permitidas ?? null;
  const ver_consumo_ia = podeVerConsumoIA(perfil.perfil, meta);

  return NextResponse.json({ ...perfil, abas_permitidas, ver_consumo_ia });
}
