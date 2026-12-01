import { buildOverviewItem, campaignState, diasSemComprar } from './agent-overview.util';
import type { RoutingRep } from '../sales-reps/sales-reps.util';

const rep = (o: Partial<RoutingRep>): RoutingRep => ({
  id: o.nome ?? 'x', nome: 'X', aliases: [], match_keys: [], nome_falado: null, phone_e164: '+5541999990000',
  departamento: 'COMERCIAL', is_default: false, active: true, destino_redirecionamento: 'CENTRAL_COMERCIAL',
  vendedor_substituto_id: null, erp_funcionario_id: null, ...o,
});
const reps = [
  rep({ id: 'c', nome: 'Central Comercial', match_keys: ['central comercial'], is_default: true }),
  rep({ id: 'a', nome: 'Ana Lima', match_keys: ['ana lima'] }),
  rep({ id: 'b', nome: 'Beto Reis', match_keys: ['beto reis'], active: false }),
  rep({ id: 'd', nome: 'Duda Sá', match_keys: ['duda sa'], phone_e164: null }),
];
const item = (v: string) =>
  buildOverviewItem({ contactId: '1', vars: { vendedor_nome: v }, fallbackVendedor: null, contactStatus: 'new', campaignStatuses: [], reps, persona: { name: 'Sofia SDR' } });

describe('agent-overview', () => {
  it('vendedor ativo com ramal', () => expect(item('ANA LIMA')).toMatchObject({ destino: 'Ana Lima', destino_tipo: 'vendedor', motivo: null }));
  it('desligado vai para a central', () => expect(item('Beto Reis')).toMatchObject({ destino: 'Central Comercial', motivo: 'desligado', vendedor: 'Beto Reis' }));
  it('sem ramal vai para a central', () => expect(item('Duda Sá')).toMatchObject({ destino: 'Central Comercial', motivo: 'sem_ramal' }));
  it('sem cadastro vai para a central', () => expect(item('Fulano')).toMatchObject({ destino: 'Central Comercial', motivo: 'sem_cadastro' }));
  it('dias sem comprar: campo direto vence, senão data ISO', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(diasSemComprar({ dias_sem_comprar: '12' }, now)).toBe(12);
    expect(diasSemComprar({ ultimo_pedido_data: '2026-11-21T00:00:00Z' }, now)).toBe(10);
    expect(diasSemComprar({ ultimo_pedido_data: 'março de 2025' }, now)).toBeNull();
  });
  it('estado na campanha', () => {
    expect(campaignState([], 'new').estado).toBe('pendente');
    expect(campaignState(['queued'], 'new').estado).toBe('pendente');
    expect(campaignState(['failed', 'escalated'], 'new').estado).toBe('transferido');
    expect(campaignState(['completed'], 'new').estado).toBe('encerrado');
  });
});
