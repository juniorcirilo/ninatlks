/**
 * Variáveis de fala derivadas da carga do ERP.
 */

const COMPANY_WORDS =
  /\b(ltda|eireli|epp|s\/?a|cia|incorpora\w*|constru\w*|empreendimentos?|engenharia|comercio|industria|condominio|associacao|participacoes)\b/;

/**
 * Primeiro nome para a saudação. Para agentes com `omitir_nome_empresa`, uma
 * razão social não vira nome de pessoa ("Olá, ADRIATICA!"): devolve ''.
 */
export function leadFirstName(
  contactName: string | null | undefined,
  options: {
    config?: Record<string, unknown> | null;
    cnpjCpf?: unknown;
  } = {},
): string {
  const name = (contactName ?? '').trim();
  const first = name.split(/\s+/)[0] ?? '';
  if (options.config?.omitir_nome_empresa !== true) return first;
  const digits =
    typeof options.cnpjCpf === 'string'
      ? options.cnpjCpf.replace(/\D/g, '')
      : '';
  if (digits.length === 14) return '';
  const plain = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return COMPANY_WORDS.test(plain) || /^\d/.test(plain) ? '' : first;
}

/** "45 dias" / "3 meses" / "mais de 6 meses"; '' se comprou há menos de 30 dias. */
export function tempoSemComprar(
  ultimoPedido: unknown,
  now: Date = new Date(),
): string {
  if (typeof ultimoPedido !== 'string') return '';
  const then = new Date(ultimoPedido).getTime();
  if (Number.isNaN(then)) return '';
  const days = Math.floor((now.getTime() - then) / 86_400_000);
  if (days < 30) return '';
  if (days < 60) return `${days} dias`;
  if (days >= 365) return 'mais de um ano';
  const months = Math.floor(days / 30);
  return months > 6 ? 'mais de 6 meses' : `${months} meses`;
}
