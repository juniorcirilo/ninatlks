import { leadFirstName, tempoSemComprar } from './lead-vars.util';

describe('lead vars', () => {
  const config = { omitir_nome_empresa: true };

  it('mantém o primeiro nome para agentes sem a opção', () => {
    expect(leadFirstName('ABC Construtora Ltda')).toBe('ABC');
  });

  it('omite razão social, por CNPJ ou pelo nome', () => {
    expect(
      leadFirstName('DN VIDROS', { config, cnpjCpf: '74.661.901/0001-60' }),
    ).toBe('');
    expect(leadFirstName('Anel Empreendimentos', { config })).toBe('');
    expect(leadFirstName('26.021.603 ELDO GOMES', { config })).toBe('');
  });

  it('mantém o nome de pessoa', () => {
    expect(
      leadFirstName('Altino Junior Hey', { config, cnpjCpf: '123.456.789-09' }),
    ).toBe('Altino');
  });

  it('descreve o tempo sem comprar', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(tempoSemComprar('2026-11-26T00:00:00Z', now)).toBe('');
    expect(tempoSemComprar('2026-10-15T00:00:00Z', now)).toBe('47 dias');
    expect(tempoSemComprar('2026-08-20T00:00:00Z', now)).toBe('3 meses');
    expect(tempoSemComprar('2026-03-01T00:00:00Z', now)).toBe('mais de 6 meses');
    expect(tempoSemComprar('2023-08-03T14:33:18.970Z', now)).toBe(
      'mais de um ano',
    );
    expect(tempoSemComprar(undefined, now)).toBe('');
  });
});
