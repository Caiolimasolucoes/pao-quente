// Datas da análise automática (dia 1 = fechamento do mês anterior; dia 15 = parcial do mês).
// Sem dependências de servidor: usado tanto pela rota quanto pelas telas.

export const MESES_NOME = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

export interface DataBR { ano: number; mes: number; dia: number } // mes 1-12

/** Data de hoje no horário de Brasília. */
export function hojeBR(agora = new Date()): DataBR {
  const s = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(agora); // AAAA-MM-DD
  const [ano, mes, dia] = s.split('-').map(Number);
  return { ano, mes, dia };
}

export function iso(ano: number, mes: number, dia: number): string {
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

export function diasNoMes(ano: number, mes: number): number {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

export function mesAnterior(ano: number, mes: number): { ano: number; mes: number } {
  return mes === 1 ? { ano: ano - 1, mes: 12 } : { ano, mes: mes - 1 };
}

/** Próxima data em que a análise automática roda (dia 1 ou 15), como dd/mm. */
export function proximaAnalise(hoje: DataBR = hojeBR()): string {
  if (hoje.dia < 15) return `15/${String(hoje.mes).padStart(2, '0')}`;
  const prox = hoje.mes === 12 ? 1 : hoje.mes + 1;
  return `01/${String(prox).padStart(2, '0')}`;
}

export function formatarDataBR(isoData: string): string {
  const [a, m, d] = isoData.split('-');
  return `${d}/${m}/${a}`;
}
