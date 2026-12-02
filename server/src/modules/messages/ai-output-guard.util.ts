/**
 * Trava de saída da IA: nada que pareça texto interno do sistema, erro de
 * provedor, resumo de compactação de contexto ou JSON bruto pode ir ao cliente.
 *
 * Origem do incidente de 02/12/2026 11:59: o OpenCode CLI, ao estourar o limite
 * de contexto do provedor, compacta a conversa e emite o resumo ("## Objective…
 * ## Work State… exceeded the provider's size limit…") como evento de texto; o
 * bridge juntava esse texto e o auto-reply o enviava pelo WhatsApp.
 */

export type UnsafeReason =
  | 'resumo_de_contexto'
  | 'erro_de_provedor'
  | 'json_bruto'
  | 'nome_de_ferramenta'
  | 'ingles_inesperado';

const SYSTEM_PATTERNS: { re: RegExp; reason: UnsafeReason }[] = [
  {
    re: /^\s*#{1,6}\s*(objective|work state|next move|relevant files|active|blocked|completed)\b/im,
    reason: 'resumo_de_contexto',
  },
  {
    re: /\b(work state|next move|relevant files)\b/i,
    reason: 'resumo_de_contexto',
  },
  { re: /generate the next (short )?response/i, reason: 'resumo_de_contexto' },
  {
    re: /conversation was compacted|context (was )?compact/i,
    reason: 'resumo_de_contexto',
  },
  {
    re: /exceeded the provider'?s? size limit|context (length|window)|maximum context|rate limit exceeded|token limit|prompt is too long/i,
    reason: 'erro_de_provedor',
  },
  {
    re: /\b(invalid[_ ]api[_ ]key|insufficient[_ ]quota|internal server error|stack ?trace|unauthorized)\b/i,
    reason: 'erro_de_provedor',
  },
  {
    re: /\b(transfer_to_number|registrar_transferencia|qualificar_lead|end_call)\b/i,
    reason: 'nome_de_ferramenta',
  },
];

const EN_WORDS = new Set(
  'the and to of is you that with for if was are this be it on as at by from or an have has not but your will can should'.split(
    ' ',
  ),
);
const PT_WORDS = new Set(
  'o a os as de do da dos das e que um uma para com não nao por em no na se mais é voce você obrigado olá ola bom dia tudo bem claro pode vou'.split(
    ' ',
  ),
);

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-zà-ú']+/g) ?? [];
}

/** Texto longo majoritariamente em inglês. */
export function looksEnglish(text: string): boolean {
  const w = words(text);
  if (w.length < 12) return false;
  const en = w.filter((x) => EN_WORDS.has(x)).length;
  const pt = w.filter((x) => PT_WORDS.has(x)).length;
  return en / w.length > 0.2 && en > pt * 2;
}

function isRawJson(text: string): boolean {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return /"(role|type|content|tool_calls?|error)"\s*:/.test(t);
  }
}

/**
 * Devolve o motivo do bloqueio, ou null se a resposta pode seguir.
 * `allowEnglish`: o cliente escreveu em inglês ou o agente está configurado em inglês.
 */
export function unsafeAiOutput(
  text: string,
  opts: { allowEnglish?: boolean } = {},
): UnsafeReason | null {
  for (const { re, reason } of SYSTEM_PATTERNS) {
    if (re.test(text)) return reason;
  }
  if (isRawJson(text)) return 'json_bruto';
  if (!opts.allowEnglish && looksEnglish(text)) return 'ingles_inesperado';
  return null;
}
