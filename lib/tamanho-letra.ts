// Tamanho da letra do sistema: muda a fonte-base da página e todo o resto (em rem) acompanha.
// Fica guardado no aparelho de cada pessoa.

export const CHAVE_LETRA = 'pq-tamanho-letra';

export const TAMANHOS_LETRA = [
  { nome: 'Normal', pct: 100 },
  { nome: 'Grande', pct: 115 },
  { nome: 'Muito grande', pct: 130 },
  { nome: 'Máxima', pct: 145 },
] as const;

/** Roda no <head>, antes de desenhar a página, para a letra não "pular" ao abrir. */
export const SCRIPT_LETRA = `try{var p=+localStorage.getItem('${CHAVE_LETRA}');if(${JSON.stringify(TAMANHOS_LETRA.map(t => t.pct))}.indexOf(p)>0)document.documentElement.style.fontSize=p+'%'}catch(e){}`;
