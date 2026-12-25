'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useDateRange } from '@/contexts/DateRangeContext';
import { MESES_CURTO, dataISO, rotuloCurto, ultimoDia } from '@/lib/periodo';
import { formatDate, hojeISO, somarDias } from '@/lib/utils';

const MESES_LONGO = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const SEMANA = ['D','S','T','Q','Q','S','S'];

/** Calendário do topo: filtra por mês fechado ou por dias. */
export default function SeletorPeriodo() {
  const { periodo, periodoLabel, mesFechado, mesInicio, ano, setRange, setDias } = useDateRange();
  const [aberto, setAberto] = useState(false);
  const [modo, setModo]     = useState<'mes' | 'dias'>('mes');
  const [vista, setVista]   = useState({ ano, mes: mesInicio }); // mês/ano que o calendário está mostrando
  // Primeiro toque (mês "AAAA-MM" ou dia "AAAA-MM-DD"); o segundo fecha o período
  const [comeco, setComeco] = useState<string | null>(null);
  const [sobre, setSobre]   = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const hoje = hojeISO();
  const anoHoje = Number(hoje.slice(0, 4));
  const mesHoje = Number(hoje.slice(5, 7)) - 1;

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setAberto(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberto(false); };
    document.addEventListener('mousedown', fora);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', fora); document.removeEventListener('keydown', esc); };
  }, [aberto]);

  function abrir() {
    if (aberto) { setAberto(false); return; }
    const [a, m] = periodo.fim.split('-').map(Number);
    setModo(mesFechado ? 'mes' : 'dias');
    setVista({ ano: a, mes: mesFechado && a === anoHoje ? mesHoje : m - 1 });
    setComeco(null); setSobre(null);
    setAberto(true);
  }
  function trocarModo(m: 'mes' | 'dias') { setModo(m); setComeco(null); setSobre(null); }
  function usarMeses(ini: number, fim: number, a: number) { setRange(ini, fim, a); setAberto(false); }
  function usarDias(de: string, ate: string) { setDias(de, ate); setAberto(false); }

  function andar(passo: number) {
    if (modo === 'mes') { setVista(v => ({ ...v, ano: v.ano + passo })); setComeco(null); setSobre(null); return; }
    setVista(v => {
      const k = v.ano * 12 + v.mes + passo;
      return { ano: Math.floor(k / 12), mes: k % 12 };
    });
  }

  function tocarMes(idx: number) {
    if (comeco === null) { setComeco(dataISO(vista.ano, idx, 1).slice(0, 7)); return; }
    usarMeses(Number(comeco.slice(5)) - 1, idx, vista.ano);
  }
  function tocarDia(dia: string) {
    if (comeco === null) { setComeco(dia); return; }
    usarDias(comeco, dia);
  }

  // Trecho pintado: o período atual ou, no meio da escolha, do primeiro toque até onde o mouse está
  const corte = modo === 'mes' ? 7 : 10;
  const pontas = comeco !== null
    ? [comeco, sobre ?? comeco].sort()
    : [periodo.inicio.slice(0, corte), periodo.fim.slice(0, corte)];
  function cor(chave: string, normal: string) {
    if (chave === pontas[0] || chave === pontas[1]) return 'bg-amber-500 text-white font-bold';
    if (chave > pontas[0] && chave < pontas[1]) return 'bg-amber-100 text-amber-900';
    return normal;
  }

  const vazios = new Date(Date.UTC(vista.ano, vista.mes, 1)).getUTCDay();
  const atalho = 'min-h-10 px-3 text-xs font-semibold text-amber-800 border border-amber-200 bg-amber-50 hover:bg-amber-100 rounded-lg';

  return (
    <div className="relative flex-shrink-0" ref={ref}>
      <button onClick={abrir} aria-expanded={aberto} aria-label={`Período: ${periodoLabel}. Tocar para mudar`}
        className="flex items-center gap-1.5 bg-gray-100 hover:bg-gray-200 transition-colors rounded-lg px-2 sm:px-3 py-1.5">
        <CalendarDays size={14} className="text-amber-600 flex-shrink-0" />
        <span className="sm:hidden text-xs font-medium text-gray-700 whitespace-nowrap">{rotuloCurto(periodo)}</span>
        <span className="hidden sm:inline text-sm font-medium text-gray-700 whitespace-nowrap">{periodoLabel}</span>
      </button>

      {aberto && (
        <div role="dialog" aria-label="Escolher período"
          className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-80 z-50 max-h-[80dvh] overflow-y-auto bg-white rounded-xl shadow-xl border border-gray-200 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex-1 grid grid-cols-2 gap-1 bg-gray-100 p-1 rounded-lg">
              {([['mes', 'Mês fechado'], ['dias', 'Por dias']] as const).map(([m, nome]) => (
                <button key={m} onClick={() => trocarModo(m)} aria-pressed={modo === m}
                  className={`min-h-10 text-sm font-semibold rounded-md ${modo === m ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'}`}>
                  {nome}
                </button>
              ))}
            </div>
            <button onClick={() => setAberto(false)} aria-label="Fechar calendário" className="p-2 -mr-2 text-gray-500 hover:text-gray-800"><X size={18} /></button>
          </div>

          <div className="flex items-center justify-between">
            <button onClick={() => andar(-1)} aria-label={modo === 'mes' ? 'Ano anterior' : 'Mês anterior'} className="p-2 rounded-lg hover:bg-gray-100 text-gray-600"><ChevronLeft size={20} /></button>
            <span className="text-sm font-bold text-gray-900">{modo === 'mes' ? vista.ano : `${MESES_LONGO[vista.mes]} ${vista.ano}`}</span>
            <button onClick={() => andar(1)} disabled={modo === 'mes' && vista.ano >= anoHoje} aria-label={modo === 'mes' ? 'Próximo ano' : 'Próximo mês'}
              className="p-2 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30"><ChevronRight size={20} /></button>
          </div>

          <p className="text-xs text-center text-gray-600" aria-live="polite">
            {modo === 'mes'
              ? comeco === null ? 'Toque no primeiro mês' : `De ${MESES_LONGO[Number(comeco.slice(5)) - 1]} até… toque no último mês`
              : comeco === null ? 'Toque no primeiro dia' : `De ${formatDate(comeco)} até… toque no último dia`}
          </p>

          {modo === 'mes' ? (
            <div className="grid grid-cols-4 gap-1" onMouseLeave={() => setSobre(null)}>
              {MESES_CURTO.map((m, idx) => {
                const chave = dataISO(vista.ano, idx, 1).slice(0, 7);
                const futuro = vista.ano === anoHoje && idx > mesHoje;
                return (
                  <button key={m} disabled={futuro} onClick={() => tocarMes(idx)} onMouseEnter={() => setSobre(chave)}
                    className={`min-h-10 rounded-lg text-sm font-medium ${futuro ? 'text-gray-300' : cor(chave, 'text-gray-700 hover:bg-gray-100')}`}>
                    {m}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-0.5" onMouseLeave={() => setSobre(null)}>
              {SEMANA.map((d, i) => <span key={i} className="text-center text-xs font-semibold text-gray-500 py-1">{d}</span>)}
              {Array.from({ length: vazios }, (_, i) => <span key={`v${i}`} />)}
              {Array.from({ length: ultimoDia(vista.ano, vista.mes) }, (_, i) => {
                const dia = dataISO(vista.ano, vista.mes, i + 1);
                return (
                  <button key={dia} onClick={() => tocarDia(dia)} onMouseEnter={() => setSobre(dia)} aria-label={formatDate(dia)}
                    className={`min-h-10 rounded-lg text-sm font-medium tabular-nums ${dia === hoje ? 'ring-1 ring-inset ring-amber-500' : ''} ${cor(dia, 'text-gray-700 hover:bg-gray-100')}`}>
                    {i + 1}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-3 border-t border-gray-100">
            {modo === 'mes' ? (
              <>
                <button className={atalho} onClick={() => usarMeses(mesHoje, mesHoje, anoHoje)}>Este mês</button>
                <button className={atalho} onClick={() => usarMeses(Math.max(0, mesHoje - 2), mesHoje, anoHoje)}>Trimestre</button>
                <button className={atalho} onClick={() => usarMeses(0, vista.ano < anoHoje ? 11 : mesHoje, vista.ano)}>{vista.ano < anoHoje ? `Todo ${vista.ano}` : 'Este ano'}</button>
              </>
            ) : (
              <>
                <button className={atalho} onClick={() => usarDias(hoje, hoje)}>Hoje</button>
                <button className={atalho} onClick={() => usarDias(somarDias(hoje, -1), somarDias(hoje, -1))}>Ontem</button>
                <button className={atalho} onClick={() => usarDias(somarDias(hoje, -6), hoje)}>Últimos 7 dias</button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
