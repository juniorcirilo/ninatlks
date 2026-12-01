import { apiClient } from "@/lib/api-client";

export type CadenceTriggerEvent = "stage_change" | "manual" | "no_show" | "meeting_attended";

export type CadenceChannel = "voice" | "whatsapp" | "email";

export type CadenceStepVariant = {
  key: string;
  message: string;
  weight?: number;
};

export type CadenceStep = {
  offset_hours: number;
  channel: CadenceChannel;
  template_key?: string | null;
  message?: string | null;
  /** Teste A/B (só WhatsApp): quando presente (2+ itens), sorteia uma
   * variante por peso em vez de usar `message`. */
  variants?: CadenceStepVariant[];
};

export type CadenceVariantMetric = {
  step_index: number;
  variant_key: string;
  sent: number;
  failed: number;
};

export type Cadence = {
  id: string;
  name: string;
  description: string | null;
  trigger_event: CadenceTriggerEvent;
  trigger_stage_id: string | null;
  enabled: boolean;
  steps: CadenceStep[];
  pending_count: number;
  waiting_count: number;
  completed_count: number;
  failed_count: number;
};

export const TRIGGER_LABEL: Record<CadenceTriggerEvent, string> = {
  manual: "Manual",
  stage_change: "Quando entra no stage",
  no_show: "Quando dá no-show",
  meeting_attended: "Após reunião realizada",
};

export const CHANNEL_LABEL: Record<CadenceChannel, string> = {
  voice: "Ligação",
  whatsapp: "WhatsApp",
  email: "E-mail",
};

export async function fetchCadences(accountId: string): Promise<Cadence[]> {
  return apiClient.get<Cadence[]>(`/accounts/${accountId}/cadences`);
}

export async function fetchCadenceVariantMetrics(
  accountId: string,
  cadenceId: string,
): Promise<CadenceVariantMetric[]> {
  return apiClient.get<CadenceVariantMetric[]>(
    `/accounts/${accountId}/cadences/${cadenceId}/variant-metrics`,
  );
}

export async function upsertCadence(input: {
  id?: string;
  account_id: string;
  name: string;
  description?: string | null;
  trigger_event: CadenceTriggerEvent;
  trigger_stage_id?: string | null;
  steps: CadenceStep[];
  enabled?: boolean;
}): Promise<string> {
  const { id } = await apiClient.post<{ id: string }>(`/accounts/${input.account_id}/cadences`, {
    id: input.id,
    name: input.name,
    description: input.description ?? null,
    trigger_event: input.trigger_event,
    trigger_stage_id: input.trigger_stage_id ?? null,
    steps: input.steps,
    enabled: input.enabled ?? true,
  });
  return id;
}

export async function deleteCadence(accountId: string, id: string): Promise<void> {
  await apiClient.delete(`/accounts/${accountId}/cadences/${id}`);
}

export async function enrollContactInCadence(
  accountId: string,
  cadenceId: string,
  contactId: string,
): Promise<string> {
  const { executionId } = await apiClient.post<{ executionId: string }>(
    `/accounts/${accountId}/cadences/${cadenceId}/enroll`,
    { contactId },
  );
  return executionId;
}
