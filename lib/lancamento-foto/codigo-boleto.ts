// Validação da linha digitável / código de barras (padrão FEBRABAN).
// Os dígitos verificadores pegam erros de leitura da foto, e o próprio código traz valor e vencimento.

export interface InfoCodigo {
  digitos: string;
  tipo: 'bancario' | 'arrecadacao' | 'desconhecido';
  valido: boolean;
  valor: number | null;
  vencimento: string | null;
}

function mod10(num: string): number {
  let soma = 0;
  let peso = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    let p = Number(num[i]) * peso;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    soma += p;
    peso = peso === 2 ? 1 : 2;
  }
  return (10 - (soma % 10)) % 10;
}

function somaMod11(num: string): number {
  let soma = 0;
  let peso = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    soma += Number(num[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  return soma % 11;
}

function dvBancario(num: string): number {
  const dv = 11 - somaMod11(num);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

function dvArrecadacaoMod11(num: string): number {
  const resto = somaMod11(num);
  if (resto === 0 || resto === 1) return 0;
  if (resto === 10) return 1;
  return 11 - resto;
}

// Fator de vencimento: dias desde 07/10/1997; em 22/02/2025 a contagem recomeçou em 1000.
function vencimentoDoFator(fator: number): string | null {
  if (!fator) return null;
  const dia = 86_400_000;
  const antigo = Date.UTC(1997, 9, 7) + fator * dia;
  const novo = Date.UTC(2025, 1, 22) + (fator - 1000) * dia;
  const hoje = Date.now();
  const escolhido = Math.abs(novo - hoje) < Math.abs(antigo - hoje) ? novo : antigo;
  return new Date(escolhido).toISOString().slice(0, 10);
}

function lerBarrasBancario(barras: string): Omit<InfoCodigo, 'digitos' | 'tipo'> {
  const semDv = barras.slice(0, 4) + barras.slice(5);
  const valido = dvBancario(semDv) === Number(barras[4]);
  const valor = Number(barras.slice(9, 19)) / 100;
  return { valido, valor: valor > 0 ? valor : null, vencimento: vencimentoDoFator(Number(barras.slice(5, 9))) };
}

export function analisarCodigo(entrada: string | null | undefined): InfoCodigo | null {
  const digitos = (entrada ?? '').replace(/\D/g, '');
  if (!digitos) return null;

  if (digitos.length === 47 && digitos[0] !== '8') {
    const camposOk =
      mod10(digitos.slice(0, 9)) === Number(digitos[9]) &&
      mod10(digitos.slice(10, 20)) === Number(digitos[20]) &&
      mod10(digitos.slice(21, 31)) === Number(digitos[31]);
    const barras =
      digitos.slice(0, 4) + digitos[32] + digitos.slice(33, 47) +
      digitos.slice(4, 9) + digitos.slice(10, 20) + digitos.slice(21, 31);
    const info = lerBarrasBancario(barras);
    return { digitos, tipo: 'bancario', ...info, valido: camposOk && info.valido };
  }

  if (digitos.length === 48 && digitos[0] === '8') {
    const usaMod10 = digitos[2] === '6' || digitos[2] === '7';
    let valido = true;
    let barras = '';
    for (let b = 0; b < 4; b++) {
      const bloco = digitos.slice(b * 12, b * 12 + 11);
      const dv = Number(digitos[b * 12 + 11]);
      const esperado = usaMod10 ? mod10(bloco) : dvArrecadacaoMod11(bloco);
      if (esperado !== dv) valido = false;
      barras += bloco;
    }
    const valorReal = digitos[2] === '6' || digitos[2] === '8';
    const valor = valorReal ? Number(barras.slice(4, 15)) / 100 : null;
    return { digitos, tipo: 'arrecadacao', valido, valor: valor && valor > 0 ? valor : null, vencimento: null };
  }

  if (digitos.length === 44 && digitos[0] !== '8') {
    return { digitos, tipo: 'bancario', ...lerBarrasBancario(digitos) };
  }

  return { digitos, tipo: 'desconhecido', valido: false, valor: null, vencimento: null };
}

function fatorDaData(vencimento: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimento)) return null;
  const [a, m, d] = vencimento.split('-').map(Number);
  const dia = Date.UTC(a, m - 1, d);
  const novo = Date.UTC(2025, 1, 22);
  const fator = dia >= novo
    ? 1000 + Math.round((dia - novo) / 86_400_000)
    : Math.round((dia - Date.UTC(1997, 9, 7)) / 86_400_000);
  return fator >= 1000 && fator <= 9999 ? String(fator) : null;
}

// Linha digitável bancária com algum dígito lido errado: os campos 1–3 têm dígito próprio, e o último
// bloco é só "fator de vencimento + valor". Se os campos 1–3 conferem, refaz o último bloco com o
// vencimento e o valor lidos e aceita somente se o dígito geral do código também bater.
export function repararCodigo(entrada: string | null | undefined, valor: number, vencimento: string): InfoCodigo | null {
  const texto = (entrada ?? '').trim();
  if (!texto) return null;
  const blocos = texto.split(/[\s.\-]+/).map(b => b.replace(/\D/g, '')).filter(Boolean);
  const digitos = blocos.join('');
  let c1: string, c2: string, c3: string, dvLido: string;
  if (blocos.length >= 7 && blocos[0].length === 5 && blocos[1].length === 5 && blocos[6].length === 1) {
    c1 = blocos[0] + blocos[1];
    c2 = blocos[2] + blocos[3];
    c3 = blocos[4] + blocos[5];
    dvLido = blocos[6];
  } else if (digitos.length >= 33) {
    c1 = digitos.slice(0, 10);
    c2 = digitos.slice(10, 21);
    c3 = digitos.slice(21, 32);
    dvLido = digitos[32];
  } else {
    return null;
  }
  // Código do banco nunca é 000 e a moeda (4º dígito) é sempre 9 (Real).
  if (c1.length !== 10 || c2.length !== 11 || c3.length !== 11 || c1[0] === '8' || c1.startsWith('000') || c1[3] !== '9') return null;
  if (mod10(c1.slice(0, 9)) !== Number(c1[9]) || mod10(c2.slice(0, 10)) !== Number(c2[10]) || mod10(c3.slice(0, 10)) !== Number(c3[10])) return null;

  const fator = fatorDaData(vencimento);
  const centavos = Math.round(valor * 100);
  if (!fator || !(centavos > 0) || centavos > 9_999_999_999) return null;
  const campo5 = fator + String(centavos).padStart(10, '0');
  const semDv = c1.slice(0, 4) + campo5 + c1.slice(4, 9) + c2.slice(0, 10) + c3.slice(0, 10);
  const dv = dvBancario(semDv);
  // O dígito geral impresso precisa bater: é ele que confirma o código refeito.
  if (dv !== Number(dvLido)) return null;
  const linha = c1 + c2 + c3 + String(dv) + campo5;
  const info = analisarCodigo(linha);
  return info?.valido ? info : null;
}

export function formatarCodigo(digitos: string): string {
  if (digitos.length === 47) {
    return `${digitos.slice(0, 5)}.${digitos.slice(5, 10)} ${digitos.slice(10, 15)}.${digitos.slice(15, 21)} ` +
      `${digitos.slice(21, 26)}.${digitos.slice(26, 32)} ${digitos[32]} ${digitos.slice(33)}`;
  }
  if (digitos.length === 48) {
    return [0, 12, 24, 36].map(i => `${digitos.slice(i, i + 11)}-${digitos[i + 11]}`).join(' ');
  }
  return digitos;
}
