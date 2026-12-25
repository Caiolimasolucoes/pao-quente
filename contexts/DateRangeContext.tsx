'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  dentro, ehMesFechado, periodoAnterior, periodoDeDias, periodoDeMeses, quantosDias, quantosMeses, rotuloPeriodo,
  type Periodo,
} from '@/lib/periodo';
import { hojeISO } from '@/lib/utils';

interface DateRangeCtx {
  periodo: Periodo;
  /** Ano do início do período (as visões anuais usam este ano). */
  ano: number;
  mesInicio: number; // 0-indexed (0=Jan … 11=Dez)
  mesFim: number;
  /** true = meses inteiros; false = escolhido por dias. */
  mesFechado: boolean;
  periodoLabel: string;
  /** Período de comparação e o texto dele. */
  anterior: Periodo;
  anteriorLabel: string;
  dias: number;
  /** Meses que o período representa (fração quando é por dias). */
  meses: number;
  noPeriodo: (data: string | null | undefined) => boolean;
  noAnterior: (data: string | null | undefined) => boolean;
  setRange: (ini: number, fim: number, ano: number) => void;
  setDias: (de: string, ate: string) => void;
}

const Ctx = createContext<DateRangeCtx>({} as DateRangeCtx);

export function DateRangeProvider({ children }: { children: React.ReactNode }) {
  // Começa em "este ano até o mês atual"
  const [periodo, setPeriodo] = useState<Periodo>(() => {
    const [a, m] = hojeISO().split('-').map(Number);
    return periodoDeMeses(0, m - 1, a);
  });

  const setRange = useCallback((ini: number, fim: number, a: number) => setPeriodo(periodoDeMeses(ini, fim, a)), []);
  const setDias  = useCallback((de: string, ate: string) => setPeriodo(periodoDeDias(de, ate)), []);

  const valor = useMemo<DateRangeCtx>(() => {
    const anterior = periodoAnterior(periodo);
    return {
      periodo,
      ano: Number(periodo.inicio.slice(0, 4)),
      mesInicio: Number(periodo.inicio.slice(5, 7)) - 1,
      mesFim: Number(periodo.fim.slice(5, 7)) - 1,
      mesFechado: ehMesFechado(periodo),
      periodoLabel: rotuloPeriodo(periodo),
      anterior,
      anteriorLabel: rotuloPeriodo(anterior),
      dias: quantosDias(periodo),
      meses: quantosMeses(periodo),
      noPeriodo: data => dentro(data, periodo),
      noAnterior: data => dentro(data, anterior),
      setRange,
      setDias,
    };
  }, [periodo, setRange, setDias]);

  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

export function useDateRange() { return useContext(Ctx); }
