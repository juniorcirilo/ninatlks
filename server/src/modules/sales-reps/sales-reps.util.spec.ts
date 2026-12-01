import {
  buildRedirectPromptBlock,
  findLeadRep,
  normalizeVendedorKey,
  planCallTransfer,
  routeTransfer,
  type RoutingRep,
} from './sales-reps.util';

function rep(
  id: string,
  nome: string,
  extra: Partial<RoutingRep> = {},
): RoutingRep {
  const aliases = extra.aliases ?? [];
  return {
    id,
    nome,
    aliases,
    match_keys: [nome, ...aliases].map(normalizeVendedorKey),
    nome_falado: null,
    phone_e164: '+554135120600',
    departamento: 'COMERCIAL',
    is_default: false,
    active: true,
    destino_redirecionamento: 'CENTRAL_COMERCIAL',
    vendedor_substituto_id: null,
    erp_funcionario_id: null,
    ...extra,
  };
}

const central = rep('central', 'Central Comercial', {
  is_default: true,
  phone_e164: '+554135120620',
  nome_falado: 'nossa central de atendimento comercial',
});
const soraya = rep('soraya', 'SORAYA CAPONI UEHARA', {
  phone_e164: '+554135120657',
});
const jaime = rep('jaime', 'JAIME JONAS DA ROCHA', {
  active: false,
  aliases: ['Jaime'],
  phone_e164: '+554135120638',
  erp_funcionario_id: 42,
});
const jaimeComSubstituto: RoutingRep = {
  ...jaime,
  destino_redirecionamento: 'VENDEDOR_SUBSTITUTO',
  vendedor_substituto_id: 'soraya',
};

const comercial = (reps: RoutingRep[], vendedorNome: string) =>
  routeTransfer(reps, { departamento: 'COMERCIAL', vendedorNome });

describe('routeTransfer', () => {
  it('vendedor ativo recebe a própria transferência', () => {
    const dest = comercial([central, soraya], 'Soraya Caponi Uehara');
    expect(dest).toMatchObject({
      source: 'vendedor',
      phone: '+554135120657',
      vendedorNome: 'SORAYA CAPONI UEHARA',
      targetSalesRepId: 'soraya',
      redirect: null,
      pendencia: null,
    });
  });

  it('desligado vai para a Central Comercial', () => {
    const dest = comercial([central, jaime], 'JAIME JONAS DA ROCHA');
    expect(dest).toMatchObject({
      source: 'padrao',
      phone: '+554135120620',
      atendenteNome: 'nossa central de atendimento comercial',
      vendedorNome: null,
      redirect: { originalSalesRepId: 'jaime', targetSalesRepId: 'central' },
      pendencia: null,
    });
  });

  it('desligado com substituto ativo vai para o substituto, citado pelo primeiro nome', () => {
    const dest = comercial([central, soraya, jaimeComSubstituto], 'Jaime');
    expect(dest).toMatchObject({
      source: 'substituto',
      phone: '+554135120657',
      atendenteNome: 'Soraya',
      vendedorNome: 'Soraya',
      redirect: { originalSalesRepId: 'jaime', targetSalesRepId: 'soraya' },
    });
  });

  it('usa o nome falado do substituto quando houver', () => {
    const dest = comercial(
      [central, { ...soraya, nome_falado: 'Sô' }, jaimeComSubstituto],
      'Jaime',
    );
    expect(dest.atendenteNome).toBe('Sô');
  });

  it('substituto também desligado cai na central, sem encadear', () => {
    const outro = rep('outro', 'Outro Vendedor');
    const sorayaDesligada: RoutingRep = {
      ...soraya,
      active: false,
      destino_redirecionamento: 'VENDEDOR_SUBSTITUTO',
      vendedor_substituto_id: 'outro',
    };
    const dest = comercial(
      [central, outro, sorayaDesligada, jaimeComSubstituto],
      'Jaime',
    );
    expect(dest).toMatchObject({
      source: 'padrao',
      phone: '+554135120620',
      redirect: { originalSalesRepId: 'jaime', targetSalesRepId: 'central' },
    });
  });

  it('substituto sem ramal cai na central', () => {
    const dest = comercial(
      [central, { ...soraya, phone_e164: null }, jaimeComSubstituto],
      'Jaime',
    );
    expect(dest.targetSalesRepId).toBe('central');
  });

  it('sem central cadastrada, não transfere para o desligado e abre pendência', () => {
    const dest = comercial([jaime], 'Jaime');
    expect(dest).toMatchObject({
      source: 'none',
      phone: null,
      redirect: { originalSalesRepId: 'jaime', targetSalesRepId: null },
      pendencia: { reason: 'sem_atendente_padrao', key: 'comercial' },
    });
  });

  it('localiza pelo código do ERP mesmo com outra grafia', () => {
    const dest = routeTransfer([central, jaime], {
      departamento: 'COMERCIAL',
      vendedorNome: 'J. J. Rocha',
      erpFuncionarioId: 42,
    });
    expect(dest.redirect?.originalSalesRepId).toBe('jaime');
  });

  it('entre homônimos, o desligado vence', () => {
    const duplicado = rep('dup', 'Jaime Jonas da Rocha');
    expect(
      findLeadRep([duplicado, jaime], { vendedorNome: 'JAIME JONAS DA ROCHA' })
        ?.id,
    ).toBe('jaime');
  });

  it('vendedor desconhecido mantém o comportamento: central com pendência', () => {
    const dest = comercial([central], 'Fulano de Tal');
    expect(dest.pendencia).toEqual({
      reason: 'sem_cadastro',
      key: 'fulano de tal',
    });
    expect(dest.redirect).toBeNull();
  });

  it('cobrança vai sempre para o padrão do financeiro', () => {
    const financeiro = rep('fin', 'Setor Financeiro', {
      departamento: 'FINANCEIRO',
      is_default: true,
      phone_e164: '+554135120651',
    });
    const dest = routeTransfer([central, financeiro, jaimeComSubstituto], {
      departamento: 'FINANCEIRO',
      vendedorNome: 'Jaime',
    });
    expect(dest).toMatchObject({ targetSalesRepId: 'fin', redirect: null });
  });
});

describe('planCallTransfer: a IA não recebe o nome de quem saiu', () => {
  const variables = {
    razao_social: 'CONSTRUTORA ALFA LTDA',
    vendedor_nome: 'JAIME JONAS DA ROCHA',
    vendedor_telefone: '+554135120638',
    resumo: 'Cotação feita com Jaime Jonas da Rocha em junho',
  };
  const semNomeAntigo = (vars: Record<string, unknown>) =>
    expect(JSON.stringify(vars).toLowerCase()).not.toContain('jaime');

  it('central: campos de vendedor ficam vazios', () => {
    const plan = planCallTransfer([central, jaime], variables, {
      departamento: 'COMERCIAL',
    });
    expect(plan.vendedorNome).toBeNull();
    expect(plan.variables).toEqual({
      razao_social: 'CONSTRUTORA ALFA LTDA',
      vendedor_nome: '',
      vendedor_telefone: '+554135120620',
      resumo: '',
    });
    semNomeAntigo(plan.variables);
  });

  it('substituto: campos de vendedor passam a ser dele', () => {
    const plan = planCallTransfer(
      [central, soraya, jaimeComSubstituto],
      variables,
      {
        departamento: 'COMERCIAL',
      },
    );
    expect(plan.vendedorNome).toBe('Soraya');
    expect(plan.variables).toMatchObject({
      vendedor_nome: 'Soraya',
      vendedor_telefone: '+554135120657',
    });
    semNomeAntigo(plan.variables);
  });

  it('vale para quem transfere só para a central (Larissa)', () => {
    const plan = planCallTransfer(
      [central, soraya, jaimeComSubstituto],
      variables,
      {
        departamento: 'COMERCIAL',
        centralOnly: true,
      },
    );
    expect(plan.vendedorNome).toBeNull();
    expect(plan.dest.targetSalesRepId).toBe('central');
    expect(plan.variables.vendedor_nome).toBe('');
    semNomeAntigo(plan.variables);
  });

  it('vale para cobrança, sem passar telefone de vendedor', () => {
    const plan = planCallTransfer([central, jaime], variables, {
      departamento: 'FINANCEIRO',
    });
    expect(plan.variables).toMatchObject({
      vendedor_nome: '',
      vendedor_telefone: '',
    });
    semNomeAntigo(plan.variables);
  });

  it('vendedor vindo do cadastro da empresa também é filtrado', () => {
    const plan = planCallTransfer(
      [central, jaime],
      { razao_social: 'ALFA' },
      { departamento: 'COMERCIAL', fallbackVendedor: 'Jaime' },
    );
    expect(plan.vendedorNome).toBeNull();
    expect(plan.variables.vendedor_nome).toBe('');
    expect(plan.dest.redirect?.originalSalesRepId).toBe('jaime');
  });

  it('responsável ativo escolhido pelo time vence o vendedor antigo do ERP', () => {
    const plan = planCallTransfer(
      [central, soraya, jaime],
      {
        vendedor_responsavel: 'SORAYA CAPONI UEHARA',
        vendedor_nome: 'JAIME JONAS DA ROCHA',
        erp_funcionario_id: 42,
      },
      { departamento: 'COMERCIAL' },
    );
    expect(plan.dest.targetSalesRepId).toBe('soraya');
    expect(plan.dest.redirect).toBeNull();
    expect(plan.variables.vendedor_nome).toBe('');
    semNomeAntigo(plan.variables);
  });

  it('não apaga dados do cliente nem de vendedor ativo', () => {
    const vars = {
      razao_social: 'Jaime Jonas da Rocha ME',
      vendedor_nome: 'SORAYA CAPONI UEHARA',
    };
    const plan = planCallTransfer([central, soraya, jaime], vars, {
      departamento: 'COMERCIAL',
    });
    expect(plan.variables).toEqual(vars);
  });

  it('a instrução do prompt cita só o destino', () => {
    const block = buildRedirectPromptBlock('Soraya');
    expect(block).toContain('Vou te transferir agora para Soraya');
    expect(block).toContain('NUNCA cite o nome de um vendedor anterior');
  });
});
