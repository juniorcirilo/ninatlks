import { apiClient } from "@/lib/api-client";

export type Departamento = "COMERCIAL" | "FINANCEIRO";

export type DestinoRedirecionamento = "CENTRAL_COMERCIAL" | "VENDEDOR_SUBSTITUTO";

export interface SalesRep {
  id: string;
  nome: string;
  aliases: string[];
  phone_e164: string | null;
  email: string | null;
  user_id: string | null;
  active: boolean;
  departamento: Departamento;
  is_default: boolean;
  nome_falado: string | null;
  /** Para onde vão as transferências quando `active` é false (desligado). */
  destino_redirecionamento: DestinoRedirecionamento;
  vendedor_substituto_id: string | null;
  erp_funcionario_id: number | null;
}

export type PendenciaReason =
  | "sem_cadastro"
  | "sem_telefone"
  | "sem_vendedor"
  | "sem_atendente_padrao";

export interface SalesRepPendencia {
  id: string;
  departamento: Departamento;
  vendedor_nome: string | null;
  vendedor_key: string;
  reason: PendenciaReason;
  campaign_id: string | null;
  fallback_number: string | null;
  occurrences: number;
  first_seen_at: string;
  last_seen_at: string;
}

export interface SalesRepInput {
  nome: string;
  aliases?: string[];
  phone?: string | null;
  email?: string | null;
  active?: boolean;
  /** COMERCIAL (default) ou FINANCEIRO — cobrança só transborda para FINANCEIRO. */
  departamento?: Departamento;
  /** Atendente padrão do departamento (um ativo por departamento). Exige telefone. */
  isDefault?: boolean;
  /** Como a IA cita o destino (ex.: "nossa central de atendimento comercial"). */
  nomeFalado?: string | null;
  destinoRedirecionamento?: DestinoRedirecionamento;
  vendedorSubstitutoId?: string | null;
  erpFuncionarioId?: number | null;
}

export interface ErpSalesRepInput {
  erp_funcionario_id: number;
  nome: string;
  status_erp: string;
}

export interface ErpImportResult {
  criados: number;
  criados_desligados: number;
  atualizados: number;
  sem_alteracao: number;
  desativados: string[];
  mantidos_desligados: string[];
  erros: { nome: string; error: string }[];
  avisos: string[];
}

export interface BulkSalesRepsResult {
  created: number;
  updated: number;
  errors: { nome: string; error: string }[];
}

const base = (accountId: string) => `/accounts/${accountId}/sales-reps`;

export const listSalesReps = (accountId: string) => apiClient.get<SalesRep[]>(base(accountId));

export const listSalesRepPendencias = (accountId: string) =>
  apiClient.get<SalesRepPendencia[]>(`${base(accountId)}/pendencias`);

export const createSalesRep = (accountId: string, input: SalesRepInput) =>
  apiClient.post<SalesRep>(base(accountId), input);

export const updateSalesRep = (accountId: string, id: string, input: SalesRepInput) =>
  apiClient.patch<SalesRep>(`${base(accountId)}/${id}`, input);

export const deleteSalesRep = (accountId: string, id: string) =>
  apiClient.delete<{ ok: true }>(`${base(accountId)}/${id}`);

export const bulkSalesReps = (accountId: string, items: SalesRepInput[]) =>
  apiClient.post<BulkSalesRepsResult>(`${base(accountId)}/bulk`, { items });

export const importErpSalesReps = (accountId: string, items: ErpSalesRepInput[]) =>
  apiClient.post<ErpImportResult>(`${base(accountId)}/import`, { items });

/**
 * Carga do ERP: JSON (lista, ou objeto com `items`) com erp_funcionario_id, nome e
 * status_erp, ou texto `código ; nome ; situação`. Lança se uma linha não tiver código.
 */
export function parseErpSalesReps(text: string): ErpSalesRepInput[] {
  const raw = text.trim();
  if (!raw) return [];
  let rows: Record<string, unknown>[];
  if (raw.startsWith("[") || raw.startsWith("{")) {
    const data = JSON.parse(raw);
    rows = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(rows)) throw new Error("O JSON precisa ser uma lista de vendedores");
  } else {
    rows = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => line.split(/[;\t]/).map((c) => c.trim()))
      // Cabeçalho: a primeira coluna não é um número.
      .filter((cols, i) => !(i === 0 && !/^\d+$/.test(cols[0] ?? "")))
      .map(([erp_funcionario_id, nome, status_erp]) => ({ erp_funcionario_id, nome, status_erp }));
  }
  return rows.map((r, i) => {
    const id = Number(r.erp_funcionario_id);
    const nome = String(r.nome ?? "").trim();
    const status = String(r.status_erp ?? "").trim();
    if (!Number.isInteger(id) || id <= 0 || !nome || !status) {
      throw new Error(`Linha ${i + 1}: informe código do ERP, nome e situação`);
    }
    return { erp_funcionario_id: id, nome, status_erp: status };
  });
}

/**
 * Importação em texto: uma linha por vendedor, colunas separadas por `;` ou tab:
 * nome ; telefone ; email ; aliases (separados por |). Cabeçalho opcional.
 */
export function parseSalesRepsText(text: string): SalesRepInput[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => line.split(/[;\t]/).map((c) => c.trim()))
    .filter((cols) => !/^nome$/i.test(cols[0] ?? ""))
    .map(([nome, phone, email, aliases]) => ({
      nome: nome ?? "",
      phone: phone || null,
      email: email || null,
      aliases: aliases ? aliases.split("|").map((a) => a.trim()).filter(Boolean) : [],
    }))
    .filter((i) => i.nome.length >= 2);
}
