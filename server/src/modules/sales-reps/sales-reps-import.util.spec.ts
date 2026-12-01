import {
  erpStatusAtivo,
  planErpImport,
  type ErpImportRep,
} from './sales-reps-import.util';
import { normalizeVendedorKey } from './sales-reps.util';

function rep(
  id: string,
  nome: string,
  extra: Partial<ErpImportRep> = {},
): ErpImportRep {
  return {
    id,
    nome,
    aliases: [],
    match_keys: [normalizeVendedorKey(nome)],
    nome_falado: null,
    phone_e164: '+554135120600',
    departamento: 'COMERCIAL',
    is_default: false,
    active: true,
    destino_redirecionamento: 'CENTRAL_COMERCIAL',
    vendedor_substituto_id: null,
    erp_funcionario_id: null,
    status_manual: false,
    ...extra,
  };
}

const item = (
  erp_funcionario_id: number,
  nome: string,
  status_erp: unknown = 'ATIVO',
) => ({
  erp_funcionario_id,
  nome,
  status_erp,
});

describe('erpStatusAtivo', () => {
  it('reconhece as grafias comuns e recusa o desconhecido', () => {
    expect([' Ativo ', 'S', true, 1].map(erpStatusAtivo)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(
      ['DEMITIDO', 'Inativo', 'Não', false, 0].map(erpStatusAtivo),
    ).toEqual(Array(5).fill(false));
    expect([undefined, '', 'férias', {}].map(erpStatusAtivo)).toEqual(
      Array(4).fill(null),
    );
  });
});

describe('planErpImport', () => {
  it('cadastra o vendedor novo já desligado quando o ERP manda inativo', () => {
    const plan = planErpImport([], [item(7, 'MARIA  SOUZA', 'DEMITIDO')]);
    expect(plan.create).toEqual([
      { erpFuncionarioId: 7, nome: 'MARIA SOUZA', active: false },
    ]);
  });

  it('não reativa quem está desligado no uTalks', () => {
    const existing = [
      rep('a', 'Ana Lima', {
        active: false,
        erp_funcionario_id: 1,
        status_manual: true,
      }),
    ];
    const plan = planErpImport(existing, [item(1, 'Ana Lima', 'ATIVO')]);
    expect(plan.update).toEqual([]);
    expect(plan.mantidosDesligados).toEqual(['Ana Lima']);
  });

  it('liga o código por nome sem tocar em ramal, nome falado ou redirecionamento', () => {
    const existing = [rep('a', 'Ana Lima', { active: false })];
    const plan = planErpImport(existing, [item(1, 'ANA LIMA', 'ATIVO')]);
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([
      {
        id: 'a',
        erpFuncionarioId: 1,
        aliases: [],
        matchKeys: ['ana lima'],
        active: false,
      },
    ]);
  });

  it('desliga quem o ERP marca como inativo', () => {
    const existing = [rep('a', 'Ana Lima', { erp_funcionario_id: 1 })];
    const plan = planErpImport(existing, [item(1, 'Ana Lima', 'INATIVO')]);
    expect(plan.desativados).toEqual(['Ana Lima']);
    expect(plan.update[0].active).toBe(false);
  });

  it('respeita o ajuste manual e o atendente padrão', () => {
    const existing = [
      rep('a', 'Ana Lima', { erp_funcionario_id: 1, status_manual: true }),
      rep('c', 'Central', { erp_funcionario_id: 2, is_default: true }),
    ];
    const plan = planErpImport(existing, [
      item(1, 'Ana Lima', 'INATIVO'),
      item(2, 'Central', 'INATIVO'),
    ]);
    expect(plan.update).toEqual([]);
    expect(plan.desativados).toEqual([]);
    expect(plan.avisos).toHaveLength(2);
  });

  it('nome novo no ERP vira grafia, sem trocar o cadastro', () => {
    const existing = [rep('a', 'Ana Lima', { erp_funcionario_id: 1 })];
    const plan = planErpImport(existing, [item(1, 'ANA LIMA PEREIRA')]);
    expect(plan.update[0]).toMatchObject({
      aliases: ['ANA LIMA PEREIRA'],
      matchKeys: ['ana lima', 'ana lima pereira'],
    });
  });

  it('repetir a mesma carga não muda nada', () => {
    const existing = [rep('a', 'Ana Lima', { erp_funcionario_id: 1 })];
    const plan = planErpImport(existing, [item(1, 'Ana Lima')]);
    expect(plan).toMatchObject({ create: [], update: [], semAlteracao: 1 });
  });

  it('homônimo com outro código vira outro cadastro, com aviso', () => {
    const existing = [rep('a', 'Ana Lima', { erp_funcionario_id: 1 })];
    const plan = planErpImport(existing, [item(2, 'Ana Lima')]);
    expect(plan.create).toHaveLength(1);
    expect(plan.avisos[0]).toContain('outro código');
  });

  it('avisa sobre provável duplicidade sem juntar sozinho', () => {
    const plan = planErpImport(
      [rep('s', 'Soraya Caponi')],
      [item(9, 'SORAYA CAPONI UEHARA')],
    );
    expect(plan.create).toHaveLength(1);
    expect(plan.avisos[0]).toContain('parece ser "Soraya Caponi"');
  });

  it('recusa linha com status desconhecido ou código repetido', () => {
    const plan = planErpImport(
      [],
      [item(1, 'Ana', 'férias'), item(2, 'Bia'), item(2, 'Carla')],
    );
    expect(plan.create.map((c) => c.nome)).toEqual(['Bia']);
    expect(plan.erros.map((e) => e.nome)).toEqual(['Ana', 'Carla']);
  });
});
