/**
 * O Supabase devolve no máximo 1000 linhas por consulta, sem avisar que cortou.
 * Busca em lotes até trazer tudo. A consulta precisa ter uma ordem fixa (ex.: terminar em `.order('id')`).
 */
export async function buscarTudo<T>(
  consulta: (de: number, ate: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const todas: T[] = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await consulta(de, de + 999);
    if (error) return { data: todas, error };
    todas.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return { data: todas, error: null };
  }
}
