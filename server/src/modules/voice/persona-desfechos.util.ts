import type { OutcomeCategory } from '../agent-tools/lead-resolve.util';

/**
 * Ajustes opcionais por agente, guardados em agent_personas.config:
 *  - nome_falado: como a IA se apresenta (ex.: "Sofia" para a persona "Sofia SDR");
 *  - desfechos: códigos próprios de desfecho, com prioridade. Substituem o
 *    catálogo genérico (call_outcomes_catalog) só para esse agente.
 */
export interface PersonaDesfecho {
  code: string;
  label: string;
  descricao: string | null;
  /** Categoria padrão equivalente — é ela que move o pipeline e os relatórios. */
  categoria: OutcomeCategory;
  /** 1 = mais valioso. */
  prioridade: number;
  /** Pedido de não ligar mais: vence qualquer prioridade e entra na lista de bloqueio. */
  bloquear: boolean;
  /**
   * Registrado antes do fato acontecer (ex.: "transferido" é gravado antes da
   * transferência): um registro posterior o substitui, mesmo valendo menos.
   */
  substituivel: boolean;
}

const CATEGORIES: readonly OutcomeCategory[] = [
  'scheduled',
  'qualified',
  'not_interested',
  'callback',
  'no_answer',
  'voicemail',
  'wrong_number',
  'escalated',
  'other',
];

export function spokenAgentName(
  persona: { name?: string | null; config?: Record<string, unknown> | null },
  fallback = 'Nina',
): string {
  const spoken = persona.config?.nome_falado;
  if (typeof spoken === 'string' && spoken.trim()) return spoken.trim();
  return persona.name ?? fallback;
}

export function personaDesfechos(
  config: Record<string, unknown> | null | undefined,
): PersonaDesfecho[] {
  const raw = config?.desfechos;
  if (!Array.isArray(raw)) return [];
  const out: PersonaDesfecho[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const code = typeof d.code === 'string' ? d.code.trim() : '';
    if (!code || out.some((o) => o.code === code)) continue;
    const categoria = CATEGORIES.find((c) => c === d.categoria) ?? 'other';
    out.push({
      code,
      label: typeof d.label === 'string' && d.label ? d.label : code,
      descricao: typeof d.descricao === 'string' ? d.descricao : null,
      categoria,
      prioridade: typeof d.prioridade === 'number' ? d.prioridade : 99,
      bloquear: d.bloquear === true,
      substituivel: d.substituivel === true,
    });
  }
  return out;
}

/**
 * Qual desfecho fica quando a ferramenta é chamada mais de uma vez na mesma
 * ligação: o mais valioso; no empate, o mais recente. Pedido de bloqueio
 * nunca é sobrescrito e sempre sobrescreve.
 */
export function chooseDesfecho(
  previous: PersonaDesfecho | undefined,
  incoming: PersonaDesfecho,
): PersonaDesfecho {
  if (!previous || incoming.bloquear) return incoming;
  if (previous.bloquear) return previous;
  if (previous.substituivel) return incoming;
  return previous.prioridade < incoming.prioridade ? previous : incoming;
}

export function buildDesfechosPromptBlock(list: PersonaDesfecho[]): string {
  const items = [...list]
    .sort((a, b) => a.prioridade - b.prioridade)
    .map(
      (d) =>
        `- \`${d.code}\` (prioridade ${d.prioridade}) — ${d.label}${d.descricao ? `: ${d.descricao}` : ''}`,
    );
  return `\n\n# DESFECHOS POSSÍVEIS\nInforme no campo \`desfecho\` da ferramenta \`qualificar_lead\` exatamente UM destes códigos. Se mais de um servir, use o de menor número de prioridade. Pedido para não ligar mais vence todos.\n${items.join('\n')}`;
}
