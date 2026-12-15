'use client';

import { createContext, useContext, useState, useEffect } from 'react';

import { TODAS_ABAS, ABAS_POR_PERFIL, abasDoUsuario } from '@/lib/permissoes';

export { TODAS_ABAS, ABAS_POR_PERFIL };

export type UsuarioLogado = {
  id: string;
  nome: string;
  email: string;
  perfil: string;
  ativo: boolean;
  unidade_restrita: string | null;
  ver_historico_faturamento: boolean;
  ver_indicadores_sensiveis: boolean;
  abas_permitidas: string[] | null;
  ver_consumo_ia?: boolean;
};

interface PermissoesCtx {
  usuarioLogado: UsuarioLogado | null;
  abasVisiveis: string[];
  resumoFinanceiro: boolean;
  resumoCompras: boolean;
  verHistoricoFaturamento: boolean;
  verIndicadoresSensiveis: boolean;
  unidadeRestrita: string | null;
  /** Pode ver quanto foi gasto com a IA (painel de consumo e custo por leitura). */
  verConsumoIA: boolean;
  simulandoComo: string | null;
  setPermissoes: (
    abas: string[],
    fin: boolean,
    compras: boolean,
    historico: boolean,
    indicadores: boolean,
    unidade: string | null,
    nome: string,
    consumoIA?: boolean,
  ) => void;
  resetarAdmin: () => void;
}

const Ctx = createContext<PermissoesCtx>({
  usuarioLogado: null,
  abasVisiveis: TODAS_ABAS,
  resumoFinanceiro: true,
  resumoCompras: true,
  verHistoricoFaturamento: true,
  verIndicadoresSensiveis: true,
  unidadeRestrita: null,
  verConsumoIA: false,
  simulandoComo: null,
  setPermissoes: () => {},
  resetarAdmin: () => {},
});

function aplicarPerfil(u: UsuarioLogado) {
  return {
    abas:       abasDoUsuario(u.perfil, u),
    resFin:     u.ver_indicadores_sensiveis,
    resComp:    true,
    historico:  u.ver_historico_faturamento,
    indicadores: u.ver_indicadores_sensiveis,
    unidade:    u.unidade_restrita ?? null,
    consumoIA:  u.ver_consumo_ia ?? u.perfil === 'Administrador',
  };
}

export function PermissoesProvider({ children }: { children: React.ReactNode }) {
  const [usuarioLogado, setUsuarioLogado]             = useState<UsuarioLogado | null>(null);
  const [abasVisiveis, setAbasVisiveis]               = useState<string[]>(TODAS_ABAS);
  const [resumoFinanceiro, setResFinanceiro]           = useState(true);
  const [resumoCompras, setResCompras]                 = useState(true);
  const [verHistoricoFaturamento, setVerHistorico]     = useState(true);
  const [verIndicadoresSensiveis, setVerIndicadores]   = useState(true);
  const [unidadeRestrita, setUnidadeRestrita]          = useState<string | null>(null);
  const [simulandoComo, setSimulandoComo]              = useState<string | null>(null);
  // Sem perfil carregado = dono do sistema (mesma regra do servidor); o padrão é esconder até carregar.
  const [verConsumoIA, setVerConsumoIA]                = useState(false);

  useEffect(() => {
    async function carregarSessao() {
      try {
        const res = await fetch('/api/usuarios/me');
        if (!res.ok) return;
        const perfil: UsuarioLogado | null = await res.json();
        if (!perfil) { setVerConsumoIA(true); return; } // logado sem perfil = dono do sistema
        setUsuarioLogado(perfil);
        // Só aplica permissões do banco se não estiver em modo simulação
        setSimulandoComo(prev => {
          if (prev) return prev; // mantém simulação ativa
          const p = aplicarPerfil(perfil);
          setAbasVisiveis(p.abas);
          setResFinanceiro(p.resFin);
          setResCompras(p.resComp);
          setVerHistorico(p.historico);
          setVerIndicadores(p.indicadores);
          setUnidadeRestrita(p.unidade);
          setVerConsumoIA(p.consumoIA);
          return null;
        });
      } catch { /* sessão não disponível */ }
    }

    carregarSessao();

    // Re-carrega permissões quando o usuário volta para a aba
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') carregarSessao();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  function setPermissoes(
    abas: string[],
    fin: boolean,
    compras: boolean,
    historico: boolean,
    indicadores: boolean,
    unidade: string | null,
    nome: string,
    consumoIA = false,
  ) {
    setAbasVisiveis(abas);
    setResFinanceiro(fin);
    setResCompras(compras);
    setVerHistorico(historico);
    setVerIndicadores(indicadores);
    setUnidadeRestrita(unidade);
    setVerConsumoIA(consumoIA);
    setSimulandoComo(nome);
  }

  function resetarAdmin() {
    setSimulandoComo(null);
    if (usuarioLogado) {
      const p = aplicarPerfil(usuarioLogado);
      setAbasVisiveis(p.abas);
      setResFinanceiro(p.resFin);
      setResCompras(p.resComp);
      setVerHistorico(p.historico);
      setVerIndicadores(p.indicadores);
      setUnidadeRestrita(p.unidade);
      setVerConsumoIA(p.consumoIA);
    } else {
      setAbasVisiveis(TODAS_ABAS);
      setResFinanceiro(true);
      setResCompras(true);
      setVerHistorico(true);
      setVerIndicadores(true);
      setUnidadeRestrita(null);
      setVerConsumoIA(true);
    }
  }

  return (
    <Ctx.Provider value={{
      usuarioLogado,
      abasVisiveis, resumoFinanceiro, resumoCompras,
      verHistoricoFaturamento, verIndicadoresSensiveis,
      unidadeRestrita, verConsumoIA, simulandoComo,
      setPermissoes, resetarAdmin,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function usePermissoes() {
  return useContext(Ctx);
}
