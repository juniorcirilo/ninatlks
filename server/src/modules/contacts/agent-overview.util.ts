import {
  isCentralOnlyPersona,
  planCallTransfer,
  transferDepartamento,
  type RoutingRep,
} from '../sales-reps/sales-reps.util';

export type CampaignState = 'pendente' | 'transferido' | 'encerrado';

export interface AgentOverviewItem {
  contact_id: string;
  /** Vendedor responsável pelo lead no ERP (como veio, sem tratar desligamento). */
  vendedor: string | null;
  /** Para onde a ligação vai de fato. */
  destino: string | null;
  destino_tipo: 'vendedor' | 'substituto' | 'central' | 'none';
  /** Por que não é o vendedor do lead; null quando é ele. */
  motivo: 'desligado' | 'sem_ramal' | 'sem_cadastro' | 'sem_vendedor' | null;
  dias_sem_comprar: number | null;
  campanha_estado: CampaignState;
  campanha_detalhe: string;
}

/**
 * Dias sem comprar. Usa `dias_sem_comprar` da carga quando existe; senão calcula
 * a partir de `ultimo_pedido_data` (ISO), que é o que a fonte da Sofia grava.
 */
export function diasSemComprar(
  vars: Record<string, unknown>,
  now: Date = new Date(),
): number | null {
  const direct = Number(vars.dias_sem_comprar);
  if (vars.dias_sem_comprar !== '' && vars.dias_sem_comprar != null && Number.isFinite(direct) && direct >= 0) {
    return Math.floor(direct);
  }
  const raw = vars.ultimo_pedido_data;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return null;
  const then = new Date(raw).getTime();
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.floor((now.getTime() - then) / 86_400_000));
}

const DETALHE: Record<string, string> = {
  pending_approval: 'Aguardando aprovação',
  queued: 'Na fila',
  placed: 'Ligando',
  ringing: 'Ligando',
  connected: 'Em ligação',
  escalated: 'Transferido para atendente',
  completed: 'Atendida',
  voicemail: 'Caixa postal',
  failed: 'Não atendeu',
  canceled: 'Cancelada',
};

export function campaignState(
  statuses: string[],
  contactStatus: string,
): { estado: CampaignState; detalhe: string } {
  if (statuses.includes('escalated')) {
    return { estado: 'transferido', detalhe: DETALHE.escalated };
  }
  const latest = statuses[0];
  if (!latest) {
    return contactStatus === 'do_not_contact'
      ? { estado: 'encerrado', detalhe: 'Não contatar' }
      : { estado: 'pendente', detalhe: 'Fora de campanha' };
  }
  const terminal = ['completed', 'voicemail', 'failed', 'canceled'].includes(latest);
  return {
    estado: terminal ? 'encerrado' : 'pendente',
    detalhe: DETALHE[latest] ?? latest,
  };
}

export function buildOverviewItem(args: {
  contactId: string;
  vars: Record<string, unknown>;
  fallbackVendedor: string | null;
  contactStatus: string;
  campaignStatuses: string[];
  reps: RoutingRep[];
  persona: { name?: string | null; config?: Record<string, unknown> | null };
  now?: Date;
}): AgentOverviewItem {
  const departamento = transferDepartamento({ persona: args.persona });
  const plan = planCallTransfer(args.reps, args.vars, {
    departamento,
    centralOnly: departamento === 'COMERCIAL' && isCentralOnlyPersona(args.persona),
    fallbackVendedor: args.fallbackVendedor,
  });
  const { dest } = plan;
  const centralNome = departamento === 'FINANCEIRO' ? 'Setor Financeiro' : 'Central Comercial';

  let motivo: AgentOverviewItem['motivo'] = null;
  if (dest.redirect) motivo = 'desligado';
  else if (dest.pendencia?.reason === 'sem_telefone') motivo = 'sem_ramal';
  else if (dest.pendencia?.reason === 'sem_cadastro') motivo = 'sem_cadastro';
  else if (dest.pendencia?.reason === 'sem_vendedor') motivo = 'sem_vendedor';

  const destino_tipo =
    dest.source === 'vendedor'
      ? 'vendedor'
      : dest.source === 'substituto'
        ? 'substituto'
        : dest.source === 'padrao'
          ? 'central'
          : 'none';
  const destinoNome =
    destino_tipo === 'vendedor' || destino_tipo === 'substituto'
      ? (dest.vendedorNome ?? dest.atendenteNome)
      : destino_tipo === 'central'
        ? centralNome
        : null;

  const camp = campaignState(args.campaignStatuses, args.contactStatus);
  return {
    contact_id: args.contactId,
    vendedor: plan.leadVendedor ?? null,
    destino: destinoNome,
    destino_tipo,
    motivo,
    dias_sem_comprar: diasSemComprar(args.vars, args.now),
    campanha_estado: camp.estado,
    campanha_detalhe: camp.detalhe,
  };
}
