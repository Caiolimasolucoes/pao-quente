import { diasEntre, somarDias } from './utils';

// Período do calendário: sempre duas datas AAAA-MM-DD, inclusive as pontas.
// "Mês fechado" é só o caso em que elas vão do dia 1 ao último dia do mês.

export interface Periodo { inicio: string; fim: string }

export const MESES_CURTO = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

const dois = (n: number) => String(n).padStart(2, '0');
export const ultimoDia = (ano: number, mes0: number) => new Date(Date.UTC(ano, mes0 + 1, 0)).getUTCDate();
export const dataISO = (ano: number, mes0: number, dia: number) => `${ano}-${dois(mes0 + 1)}-${dois(dia)}`;
const partes = (data: string) => { const [a, m, d] = data.split('-').map(Number); return { ano: a, mes: m - 1, dia: d }; };

export function periodoDeMeses(mesIni: number, mesFim: number, ano: number): Periodo {
  const [a, b] = mesIni <= mesFim ? [mesIni, mesFim] : [mesFim, mesIni];
  return { inicio: dataISO(ano, a, 1), fim: dataISO(ano, b, ultimoDia(ano, b)) };
}

export function periodoDeDias(a: string, b: string): Periodo {
  return a <= b ? { inicio: a, fim: b } : { inicio: b, fim: a };
}

export function ehMesFechado({ inicio, fim }: Periodo): boolean {
  const i = partes(inicio), f = partes(fim);
  return i.ano === f.ano && i.dia === 1 && f.dia === ultimoDia(f.ano, f.mes);
}

/** "Dez 2026", "Jan–Dez 2026", "06/12/2026", "01 a 06/12/2026", "28/12/2026 a 05/01/2027". */
export function rotuloPeriodo(p: Periodo): string {
  const i = partes(p.inicio), f = partes(p.fim);
  if (ehMesFechado(p)) {
    return i.mes === f.mes ? `${MESES_CURTO[i.mes]} ${i.ano}` : `${MESES_CURTO[i.mes]}–${MESES_CURTO[f.mes]} ${i.ano}`;
  }
  const fim = `${dois(f.dia)}/${dois(f.mes + 1)}/${f.ano}`;
  if (p.inicio === p.fim) return fim;
  if (i.ano !== f.ano) return `${dois(i.dia)}/${dois(i.mes + 1)}/${i.ano} a ${fim}`;
  if (i.mes !== f.mes) return `${dois(i.dia)}/${dois(i.mes + 1)} a ${fim}`;
  return `${dois(i.dia)} a ${fim}`;
}

/** Versão curta para o botão do calendário no celular: "Dez", "Jan–Dez", "01–06/12". */
export function rotuloCurto(p: Periodo): string {
  const i = partes(p.inicio), f = partes(p.fim);
  if (ehMesFechado(p)) return i.mes === f.mes ? MESES_CURTO[i.mes] : `${MESES_CURTO[i.mes]}–${MESES_CURTO[f.mes]}`;
  const fim = `${dois(f.dia)}/${dois(f.mes + 1)}`;
  if (p.inicio === p.fim) return fim;
  return i.mes === f.mes && i.ano === f.ano ? `${dois(i.dia)}–${fim}` : `${dois(i.dia)}/${dois(i.mes + 1)}–${fim}`;
}

function mesAntes(data: string): string {
  const { ano, mes, dia } = partes(data);
  const [a, m] = mes === 0 ? [ano - 1, 11] : [ano, mes - 1];
  return dataISO(a, m, Math.min(dia, ultimoDia(a, m)));
}

/**
 * Período usado na comparação:
 * - um mês fechado → o mês anterior; vários meses → os mesmos meses do ano anterior;
 * - dias → os mesmos dias do mês anterior (01 a 06/12 compara com 01 a 06/11);
 * - mais de 31 dias soltos → os dias imediatamente antes, na mesma quantidade.
 */
export function periodoAnterior(p: Periodo): Periodo {
  const i = partes(p.inicio), f = partes(p.fim);
  if (ehMesFechado(p)) {
    if (i.mes !== f.mes) return periodoDeMeses(i.mes, f.mes, i.ano - 1);
    return i.mes === 0 ? periodoDeMeses(11, 11, i.ano - 1) : periodoDeMeses(i.mes - 1, i.mes - 1, i.ano);
  }
  const dias = quantosDias(p);
  if (dias <= 31) {
    // Mesma quantidade de dias, sem encostar no período atual
    const inicio = mesAntes(p.inicio), fim = somarDias(inicio, dias - 1), limite = somarDias(p.inicio, -1);
    return { inicio, fim: fim < limite ? fim : limite };
  }
  return { inicio: somarDias(p.inicio, -dias), fim: somarDias(p.inicio, -1) };
}

export const quantosDias = (p: Periodo) => diasEntre(p.inicio, p.fim) + 1;

/** Quantos meses o período representa (6 dias de dezembro = 6/31), para a meta mensal proporcional. */
export function quantosMeses(p: Periodo): number {
  const i = partes(p.inicio), f = partes(p.fim);
  if (ehMesFechado(p)) return f.mes - i.mes + 1;
  let total = 0;
  for (let k = i.ano * 12 + i.mes; k <= f.ano * 12 + f.mes; k++) {
    const a = Math.floor(k / 12), m = k % 12, n = ultimoDia(a, m);
    const de = k === i.ano * 12 + i.mes ? i.dia : 1;
    const ate = k === f.ano * 12 + f.mes ? f.dia : n;
    total += (ate - de + 1) / n;
  }
  return total;
}

export const dentro = (data: string | null | undefined, p: Periodo) => !!data && data >= p.inicio && data <= p.fim;
