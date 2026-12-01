/** DataSource e EntityManager (tx do request) — ambos têm `query`. */
type Queryable = { query: <T = any>(sql: string, params?: any[]) => Promise<T> };

export type Departamento = 'COMERCIAL' | 'FINANCEIRO';

/** "João  da Sílva" → "joao da silva": chave de de-para ERP ↔ sales_reps. */
export function normalizeVendedorKey(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "+55[41]3512-0638" / "(41) 3512-0638" → "+554135120638". Sem DDI assume Brasil (+55). */
export function normalizeE164(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const full =
    digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
  const e164 = `+${full}`;
  return /^\+[1-9][0-9]{9,14}$/.test(e164) ? e164 : null;
}

/**
 * persona.config.kind é o sinal canônico, mas personas antigas (ex.: "Diego Cobrança")
 * têm config={}; o fallback por nome é o mesmo usado na sync da ElevenLabs.
 */
export function isCobrancaPersona(persona: {
  name?: string | null;
  config?: Record<string, unknown> | null;
}): boolean {
  return (
    persona.config?.kind === 'cobranca' ||
    /cobran|inadimpl|d[ií]vida|cart[eé]ira/i.test(persona.name ?? '')
  );
}

/** Cobrança → FINANCEIRO (nunca vendedor). Persona de cobrança ou campanha de cobrança. */
export function transferDepartamento(args: {
  persona?: { name?: string | null; config?: Record<string, unknown> | null };
  campaignKind?: string | null;
}): Departamento {
  if (args.campaignKind === 'cobranca') return 'FINANCEIRO';
  if (args.persona && isCobrancaPersona(args.persona)) return 'FINANCEIRO';
  return 'COMERCIAL';
}

/**
 * Larissa é SDR de reativação (cliente sem pedido/orçamento fechado): mesmo quando o
 * ERP tem um vendedor casado com o lead, a transferência dela é SEMPRE para a central
 * comercial — nunca de volta para o vendedor específico (negócio já não fechou com ele).
 * Mesmo padrão de fallback por nome usado em `isCobrancaPersona`.
 */
export function isCentralOnlyPersona(persona: {
  name?: string | null;
  config?: Record<string, unknown> | null;
}): boolean {
  return (
    persona.config?.transferCentralOnly === true ||
    // cobre os dois jeitos de grafar o nome já vistos em produção: "Larissa" e "Larrisa".
    /lar+is+a/i.test(persona.name ?? '')
  );
}

export type PendenciaReason =
  | 'sem_vendedor'
  | 'sem_cadastro'
  | 'sem_telefone'
  | 'sem_atendente_padrao';

export type DestinoRedirecionamento = 'CENTRAL_COMERCIAL' | 'VENDEDOR_SUBSTITUTO';

/** Linha de sales_reps usada no roteamento. `active = false` = desligado/demitido. */
export interface RoutingRep {
  id: string;
  nome: string;
  aliases: string[];
  match_keys: string[];
  nome_falado: string | null;
  phone_e164: string | null;
  departamento: Departamento;
  is_default: boolean;
  active: boolean;
  destino_redirecionamento: DestinoRedirecionamento;
  vendedor_substituto_id: string | null;
  erp_funcionario_id: number | null;
}

export interface TransferDestination {
  departamento: Departamento;
  /** Telefone E.164 de destino; null = sem destino (ligação segue sem transferência). */
  phone: string | null;
  /** Como a IA cita o destino ("Soraya", "nossa central de atendimento comercial"). */
  atendenteNome: string | null;
  /** Nome do vendedor que a IA pode citar (compat {{vendedor_nome}}). Nunca um desligado. */
  vendedorNome: string | null;
  source: 'vendedor' | 'substituto' | 'padrao' | 'none';
  pendencia: { reason: PendenciaReason; key: string } | null;
  /** Cadastro para onde a ligação vai. */
  targetSalesRepId: string | null;
  /** Preenchido quando o lead era de um vendedor desligado e a ligação foi desviada. */
  redirect: { originalSalesRepId: string; targetSalesRepId: string | null } | null;
}

export interface RouteArgs {
  departamento: Departamento;
  vendedorNome?: string | null;
  erpFuncionarioId?: number | null;
  /** true = ignora o vendedor do lead e vai direto pro atendente padrão (ver isCentralOnlyPersona). */
  centralOnly?: boolean;
}

/** Cadastros da conta (ativos e desligados) usados no roteamento. */
export async function loadRoutingReps(
  dataSource: Queryable,
  accountId: string,
): Promise<RoutingRep[]> {
  return dataSource.query<RoutingRep[]>(
    `SELECT id, nome, aliases, match_keys, nome_falado, phone_e164, departamento, is_default,
            active, destino_redirecionamento, vendedor_substituto_id, erp_funcionario_id
       FROM public.sales_reps
      WHERE account_id = $1
      ORDER BY created_at ASC`,
    [accountId],
  );
}

const ERP_ID_VARIABLE_KEYS = ['erp_funcionario_id', 'vendedor_erp_id', 'vendedor_funcionario_id'];

/** Código do vendedor no ERP, quando a fonte de dados manda um. */
export function erpFuncionarioIdFrom(variables: Record<string, unknown>): number | null {
  for (const k of ERP_ID_VARIABLE_KEYS) {
    const n = Number(variables[k]);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

/**
 * Cadastro comercial do vendedor do lead. O código do ERP vence o nome. Entre
 * homônimos, um desligado vence: na dúvida, a ligação não vai para quem saiu.
 */
export function findLeadRep(
  reps: RoutingRep[],
  args: { vendedorNome?: string | null; erpFuncionarioId?: number | null },
): RoutingRep | null {
  const comercial = reps.filter((r) => r.departamento === 'COMERCIAL');
  if (args.erpFuncionarioId) {
    const byId = comercial.find((r) => r.erp_funcionario_id === args.erpFuncionarioId);
    if (byId) return byId;
  }
  const key = normalizeVendedorKey(args.vendedorNome);
  if (!key) return null;
  // `sort` é estável: no empate vale a ordem de cadastro.
  return (
    comercial
      .filter((r) => r.match_keys.includes(key))
      .sort(
        (a, b) =>
          Number(a.active) - Number(b.active) || Number(!a.phone_e164) - Number(!b.phone_e164),
      )[0] ?? null
  );
}

/** "SORAYA CAPONI UEHARA" → "Soraya"; `nome_falado` preenchido tem prioridade. */
export function spokenRepName(rep: { nome: string; nome_falado: string | null }): string {
  const spoken = rep.nome_falado?.trim();
  if (spoken) return spoken;
  const first = rep.nome.trim().split(/\s+/)[0] ?? '';
  return first.charAt(0).toLocaleUpperCase('pt-BR') + first.slice(1).toLocaleLowerCase('pt-BR');
}

function defaultRep(reps: RoutingRep[], departamento: Departamento): RoutingRep | null {
  return (
    reps.find(
      (r) => r.departamento === departamento && r.is_default && r.active && r.phone_e164,
    ) ?? null
  );
}

/**
 * Destino de transferência da ligação, SEGREGADO por departamento.
 *  - COMERCIAL: vendedor do lead (ativo e com telefone) → atendente padrão COMERCIAL → none
 *    (o chamador ainda pode cair no número da campanha, comportamento legado).
 *    Vendedor DESLIGADO: substituto configurado, se ativo e com telefone; senão a central.
 *  - FINANCEIRO: SEMPRE o atendente padrão FINANCEIRO. O vendedor do lead é ignorado de
 *    propósito: cobrança nunca transborda para a equipe de vendas.
 */
export function routeTransfer(reps: RoutingRep[], args: RouteArgs): TransferDestination {
  const { departamento } = args;
  const toDefault = (
    pendencia: TransferDestination['pendencia'],
    original: RoutingRep | null = null,
  ): TransferDestination => {
    const def = defaultRep(reps, departamento);
    return {
      departamento,
      phone: def?.phone_e164 ?? null,
      atendenteNome: def ? def.nome_falado?.trim() || def.nome : null,
      vendedorNome: null,
      source: def ? 'padrao' : 'none',
      pendencia:
        !def && (departamento === 'FINANCEIRO' || args.centralOnly || original)
          ? { reason: 'sem_atendente_padrao', key: departamento.toLowerCase() }
          : pendencia,
      targetSalesRepId: def?.id ?? null,
      redirect: original
        ? { originalSalesRepId: original.id, targetSalesRepId: def?.id ?? null }
        : null,
    };
  };

  if (departamento === 'FINANCEIRO' || args.centralOnly) return toDefault(null);

  const key = normalizeVendedorKey(args.vendedorNome);
  const rep = findLeadRep(reps, args);
  if (!rep) {
    return toDefault(
      key ? { reason: 'sem_cadastro', key } : { reason: 'sem_vendedor', key: '(sem vendedor)' },
    );
  }

  if (!rep.active) {
    const substitute =
      rep.destino_redirecionamento === 'VENDEDOR_SUBSTITUTO'
        ? reps.find(
            (r) =>
              r.id === rep.vendedor_substituto_id &&
              r.departamento === 'COMERCIAL' &&
              r.active &&
              r.phone_e164,
          )
        : undefined;
    if (!substitute) return toDefault(null, rep);
    const name = spokenRepName(substitute);
    return {
      departamento,
      phone: substitute.phone_e164,
      atendenteNome: name,
      vendedorNome: name,
      source: 'substituto',
      pendencia: null,
      targetSalesRepId: substitute.id,
      redirect: { originalSalesRepId: rep.id, targetSalesRepId: substitute.id },
    };
  }

  if (!rep.phone_e164) {
    return toDefault({ reason: 'sem_telefone', key: key || normalizeVendedorKey(rep.nome) });
  }
  return {
    departamento,
    phone: rep.phone_e164,
    atendenteNome: rep.nome_falado?.trim() || rep.nome,
    vendedorNome: rep.nome,
    source: 'vendedor',
    pendencia: null,
    targetSalesRepId: rep.id,
    redirect: null,
  };
}

const VENDOR_NAME_KEYS = ['vendedor_responsavel', 'vendedor_nome', 'vendedor'];
const VENDOR_PHONE_KEYS = ['vendedor_telefone', 'telefone_vendedor'];
/** Identificam o cliente: nunca são apagados, mesmo parecidos com o nome de um vendedor. */
const CLIENT_KEYS = ['razao_social', 'nome_fantasia', 'cnpj_cpf'];

/**
 * Tira das variáveis da ligação tudo que levaria a IA a citar um vendedor
 * desligado. Se o responsável pelo lead saiu, os campos de vendedor passam a
 * apontar para o `replacement` (substituto) ou ficam vazios — os prompts já
 * tratam vazio como "nossa equipe comercial".
 */
export function scrubDismissedVendors(
  variables: Record<string, unknown>,
  reps: RoutingRep[],
  args: { leadDismissed: boolean; replacementName: string | null; replacementPhone: string | null },
): Record<string, unknown> {
  const isDismissedName = (value: string) => findLeadRep(reps, { vendedorNome: value })?.active === false;
  // Só nomes compostos são procurados no meio de texto livre (um primeiro nome
  // solto casaria com muita coisa que não é o vendedor).
  const fullNames = reps
    .filter((r) => !r.active)
    .flatMap((r) => r.match_keys)
    .filter((k) => k.includes(' ') && isDismissedName(k));
  const mentionsDismissed = (value: string) => {
    const text = ` ${normalizeVendedorKey(value)} `;
    return fullNames.some((k) => text.includes(` ${k} `));
  };

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(variables)) {
    out[key] = value;
    if (typeof value !== 'string' || CLIENT_KEYS.includes(key)) continue;
    if (VENDOR_NAME_KEYS.includes(key)) {
      if (isDismissedName(value)) out[key] = args.replacementName ?? '';
    } else if (mentionsDismissed(value)) {
      out[key] = '';
    }
  }
  if (args.leadDismissed) {
    for (const k of VENDOR_NAME_KEYS) {
      if (k in out || k === 'vendedor_nome') out[k] = args.replacementName ?? '';
    }
    for (const k of VENDOR_PHONE_KEYS) {
      if (k in out) out[k] = args.replacementPhone ?? '';
    }
  }
  return out;
}

/** Sem acesso ao cadastro, não dá para saber quem saiu: não cita vendedor nenhum. */
export function hideAllVendors(variables: Record<string, unknown>): Record<string, unknown> {
  const out = { ...variables };
  for (const k of [...VENDOR_NAME_KEYS, ...VENDOR_PHONE_KEYS]) {
    if (k in out) out[k] = '';
  }
  return out;
}

/**
 * Tudo que o disparo (e a prévia) precisa saber sobre o vendedor de um lead:
 * destino da transferência e variáveis seguras para a IA.
 */
export function planCallTransfer(
  reps: RoutingRep[],
  variables: Record<string, unknown>,
  args: {
    departamento: Departamento;
    centralOnly?: boolean;
    /** Vendedor da empresa do contato, usado quando as variáveis não trazem nenhum. */
    fallbackVendedor?: string | null;
  },
): {
  dest: TransferDestination;
  leadVendedor: string | undefined;
  /** Nome que a IA pode citar como {{vendedor_nome}}; null = não citar. */
  vendedorNome: string | null;
  variables: Record<string, unknown>;
} {
  // `vendedor_responsavel` (carteira/lista, editável pelo time) vence `vendedor_nome`
  // (vendedor da cotação no ERP): um contato pode ter as duas chaves com valores
  // diferentes, e a edição deliberada na lista é a intenção do operador.
  const leadVendedor =
    VENDOR_NAME_KEYS.map((k) => variables[k]).find(
      (v): v is string => typeof v === 'string' && v.trim() !== '',
    ) ??
    args.fallbackVendedor ??
    undefined;
  // O código do ERP se refere ao vendedor do cadastro; não passa por cima da escolha do time.
  const erpFuncionarioId = variables.vendedor_responsavel
    ? null
    : erpFuncionarioIdFrom(variables);
  const lead = { vendedorNome: leadVendedor, erpFuncionarioId };
  const dest = routeTransfer(reps, {
    departamento: args.departamento,
    centralOnly: args.centralOnly,
    ...lead,
  });
  const leadDismissed = findLeadRep(reps, lead)?.active === false;
  // Só um substituto pode ser citado no lugar de quem saiu.
  const replacementName =
    leadDismissed && dest.source === 'substituto' ? dest.vendedorNome : null;
  return {
    dest,
    leadVendedor,
    // centralOnly: não expõe o vendedor do lead — a IA sempre fala "central
    // comercial", nunca o nome de quem perdeu a venda.
    vendedorNome: args.centralOnly
      ? null
      : leadDismissed
        ? replacementName
        : (dest.vendedorNome ?? leadVendedor ?? null),
    variables: scrubDismissedVendors(variables, reps, {
      leadDismissed,
      replacementName,
      replacementPhone: args.departamento === 'COMERCIAL' ? dest.phone : null,
    }),
  };
}

/** Instrução anexada ao prompt da ligação desviada. Não leva o nome antigo de propósito. */
export function buildRedirectPromptBlock(destino: string): string {
  return `\n\n# TRANSFERÊNCIA NESTA LIGAÇÃO\nQuem atende este cliente agora é: ${destino}. Ao transferir, diga: "Vou te transferir agora para ${destino}". NUNCA cite o nome de um vendedor anterior nem comente saída ou desligamento de ninguém. Se o cliente perguntar por outra pessoa, diga apenas que ${destino} vai atendê-lo.`;
}

/** Atendente padrão ativo do departamento (com telefone), ou null. */
export async function getDefaultAtendente(
  dataSource: Queryable,
  accountId: string,
  departamento: Departamento,
): Promise<{ nome: string; nomeFalado: string; phone: string } | null> {
  const r = defaultRep(await loadRoutingReps(dataSource, accountId), departamento);
  if (!r?.phone_e164) return null;
  return { nome: r.nome, nomeFalado: r.nome_falado?.trim() || r.nome, phone: r.phone_e164 };
}

/** Upsert da pendência aberta (uma por conta+departamento+vendedor+motivo; conta ocorrências). */
export async function recordSalesRepPendencia(
  dataSource: Queryable,
  args: {
    accountId: string;
    departamento: Departamento;
    key: string;
    vendedorNome: string | null;
    reason: PendenciaReason;
    campaignId: string | null;
    fallbackNumber: string | null;
  },
): Promise<void> {
  await dataSource.query(
    `INSERT INTO public.sales_rep_pendencias
       (account_id, departamento, vendedor_key, vendedor_nome, reason, campaign_id, fallback_number)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (account_id, departamento, vendedor_key, reason) WHERE resolved_at IS NULL
     DO UPDATE SET occurrences = public.sales_rep_pendencias.occurrences + 1,
                   last_seen_at = now(),
                   campaign_id = EXCLUDED.campaign_id,
                   fallback_number = EXCLUDED.fallback_number`,
    [
      args.accountId,
      args.departamento,
      args.key,
      args.vendedorNome,
      args.reason,
      args.campaignId,
      args.fallbackNumber,
    ],
  );
}
