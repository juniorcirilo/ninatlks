import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fecha 2 lacunas de risco (Alto) apontadas na auditoria de 2026-11-11:
 *
 * 1. Stop-on-reply para cadência de WhatsApp — `cadence-tick.processor.ts`
 *    avançava a régua sem nunca checar se o contato respondeu. Agora toda
 *    resposta inbound (SMS ou WhatsApp) cancela as execuções 'pending' da
 *    cadência daquele contato, via `cadence_cancel_pending_for_contact`.
 *
 * 2. Opt-out verbal (ligação) ou em texto livre (WhatsApp) não alimentava
 *    `dnc_list` — só o STOP de SMS (carrier keyword) tinha esse caminho
 *    (`tg_sms_optout_to_dnc`, 20260420120000-Compliance.ts). Agora
 *    `webhook_apply_reply_side_effects` cobre WhatsApp, e a classificação de
 *    ligação chama o equivalente quando a transcrição contém um pedido de
 *    opt-out (ver CallClassificationService).
 *
 * 3. Botão manual "confirmar pagamento"/"confirmar aprovação" — enquanto o
 *    evento automático do ERP não existe, o operador marca na tela e a
 *    plataforma cancela sozinha os contatos de campanha de cobrança/orçamento
 *    ainda não discados para aquele cliente, em vez de depender de alguém
 *    lembrar de pausar manualmente.
 */
export class CadenceReplyStopAndManualConfirm20261111120000
  implements MigrationInterface
{
  name = 'CadenceReplyStopAndManualConfirm20261111120000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── 1. cadence_cancel_pending_for_contact ────────────────────────────
    await queryRunner.query(`
create or replace function public.cadence_cancel_pending_for_contact(
  _contact_id uuid,
  _reason text default 'contact_replied'
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  with canceled as (
    update public.follow_up_executions
       set status = 'canceled',
           last_error = _reason,
           updated_at = now()
     where contact_id = _contact_id
       and status = 'pending'
    returning 1
  )
  select count(*) into v_count from canceled;
  return v_count;
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.cadence_cancel_pending_for_contact(uuid, text) from public;
`);
    await queryRunner.query(`
grant execute on function public.cadence_cancel_pending_for_contact(uuid, text) to authenticated, service_role;
`);

    // ── 2. webhook_contact_lookup — resolve contact_id/phone por identifier,
    //    sem reabrir/alterar webhook_ingest_inbound_message (usado por SMS e
    //    WhatsApp, risco alto de regressão se mexido). ──────────────────────
    await queryRunner.query(`
create or replace function public.webhook_contact_lookup(
  _account_id uuid,
  _identifier text
) returns table (contact_id uuid, phone_number text)
language sql
stable
security definer
set search_path = public
as $$
  select id, phone_number from public.contacts
   where account_id = _account_id and identifier = _identifier
   limit 1;
$$;
`);
    await queryRunner.query(`
revoke all on function public.webhook_contact_lookup(uuid, text) from public;
`);
    await queryRunner.query(`
grant execute on function public.webhook_contact_lookup(uuid, text) to authenticated, service_role;
`);

    // ── 3. webhook_apply_reply_side_effects — chamado pelo InboundMessageService
    //    depois de toda mensagem inbound (SMS/WhatsApp) gravada com sucesso. ──
    await queryRunner.query(`
create or replace function public.webhook_apply_reply_side_effects(
  _account_id uuid,
  _contact_id uuid,
  _phone_number text,
  _is_optout boolean,
  _optout_source text default null,
  _optout_note text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.cadence_cancel_pending_for_contact(_contact_id, 'contact_replied');

  if _is_optout and _phone_number is not null then
    insert into public.dnc_list (account_id, phone_number, reason, source, notes)
    values (_account_id, _phone_number, 'stop_reply', _optout_source, _optout_note)
    on conflict (account_id, phone_number) do nothing;
  end if;
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.webhook_apply_reply_side_effects(uuid, uuid, text, boolean, text, text) from public;
`);
    await queryRunner.query(`
grant execute on function public.webhook_apply_reply_side_effects(uuid, uuid, text, boolean, text, text) to authenticated, service_role;
`);

    // ── 4. Colunas de confirmação manual ──────────────────────────────────
    await queryRunner.query(`
alter table public.cobranca_titulos
  add column if not exists pago_confirmado_em timestamptz,
  add column if not exists pago_confirmado_por uuid;
`);
    await queryRunner.query(`
alter table public.orcamentos_erp
  add column if not exists aprovado_confirmado_em timestamptz,
  add column if not exists aprovado_confirmado_por uuid;
`);

    // ── 5. cobranca_titulo_confirm_payment ───────────────────────────────
    // Cancela só os contatos de campanha ainda não discados (queued /
    // pending_approval) ligados ao agente de cobrança (document_kind) deste
    // cliente — não toca campanhas de outro propósito (ex.: SDR ativo no
    // mesmo contato), e não apaga histórico de ligações já feitas.
    await queryRunner.query(`
create or replace function public.cobranca_titulo_confirm_payment(
  _account_id uuid,
  _titulo_id uuid,
  _user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contact_id uuid;
  v_campaigns_canceled integer;
  v_cadences_canceled integer;
begin
  update public.cobranca_titulos
     set pago_confirmado_em = now(),
         pago_confirmado_por = _user_id,
         status_titulo = 'pago_confirmado',
         updated_at = now()
   where id = _titulo_id and account_id = _account_id
  returning contact_id into v_contact_id;

  if v_contact_id is null then
    return jsonb_build_object('ok', false, 'reason', 'titulo_not_found');
  end if;

  with canceled as (
    update public.voice_campaign_contacts vcc
       set status = 'canceled',
           last_error = 'Pagamento confirmado manualmente',
           finished_at = now(),
           updated_at = now()
     where vcc.contact_id = v_contact_id
       and vcc.account_id = _account_id
       and vcc.status in ('queued', 'pending_approval')
       and vcc.campaign_id in (
         select vc.id from public.voice_campaigns vc
         join public.contact_lists cl on cl.id = vc.source_list_id
         join public.agent_personas ap on cl.external_key = 'agent:' || ap.id::text
         where ap.account_id = _account_id and ap.document_kind = 'cobranca'
       )
    returning 1
  )
  select count(*) into v_campaigns_canceled from canceled;

  v_cadences_canceled := public.cadence_cancel_pending_for_contact(v_contact_id, 'payment_confirmed_manually');

  return jsonb_build_object(
    'ok', true,
    'contact_id', v_contact_id,
    'campaign_contacts_canceled', v_campaigns_canceled,
    'cadences_canceled', v_cadences_canceled
  );
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.cobranca_titulo_confirm_payment(uuid, uuid, uuid) from public;
`);
    await queryRunner.query(`
grant execute on function public.cobranca_titulo_confirm_payment(uuid, uuid, uuid) to authenticated, service_role;
`);

    // ── 6. orcamento_confirm_aprovacao (mesma lógica, document_kind='orcamento') ──
    await queryRunner.query(`
create or replace function public.orcamento_confirm_aprovacao(
  _account_id uuid,
  _orcamento_id uuid,
  _user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contact_id uuid;
  v_campaigns_canceled integer;
  v_cadences_canceled integer;
begin
  update public.orcamentos_erp
     set aprovado_confirmado_em = now(),
         aprovado_confirmado_por = _user_id,
         status_orcamento = 'aprovado_confirmado',
         updated_at = now()
   where id = _orcamento_id and account_id = _account_id
  returning contact_id into v_contact_id;

  if v_contact_id is null then
    return jsonb_build_object('ok', false, 'reason', 'orcamento_not_found');
  end if;

  with canceled as (
    update public.voice_campaign_contacts vcc
       set status = 'canceled',
           last_error = 'Orçamento confirmado manualmente',
           finished_at = now(),
           updated_at = now()
     where vcc.contact_id = v_contact_id
       and vcc.account_id = _account_id
       and vcc.status in ('queued', 'pending_approval')
       and vcc.campaign_id in (
         select vc.id from public.voice_campaigns vc
         join public.contact_lists cl on cl.id = vc.source_list_id
         join public.agent_personas ap on cl.external_key = 'agent:' || ap.id::text
         where ap.account_id = _account_id and ap.document_kind = 'orcamento'
       )
    returning 1
  )
  select count(*) into v_campaigns_canceled from canceled;

  v_cadences_canceled := public.cadence_cancel_pending_for_contact(v_contact_id, 'quote_approved_manually');

  return jsonb_build_object(
    'ok', true,
    'contact_id', v_contact_id,
    'campaign_contacts_canceled', v_campaigns_canceled,
    'cadences_canceled', v_cadences_canceled
  );
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.orcamento_confirm_aprovacao(uuid, uuid, uuid) from public;
`);
    await queryRunner.query(`
grant execute on function public.orcamento_confirm_aprovacao(uuid, uuid, uuid) to authenticated, service_role;
`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `drop function if exists public.orcamento_confirm_aprovacao(uuid, uuid, uuid);`,
    );
    await queryRunner.query(
      `drop function if exists public.cobranca_titulo_confirm_payment(uuid, uuid, uuid);`,
    );
    await queryRunner.query(`
alter table public.orcamentos_erp
  drop column if exists aprovado_confirmado_em,
  drop column if exists aprovado_confirmado_por;
`);
    await queryRunner.query(`
alter table public.cobranca_titulos
  drop column if exists pago_confirmado_em,
  drop column if exists pago_confirmado_por;
`);
    await queryRunner.query(
      `drop function if exists public.webhook_apply_reply_side_effects(uuid, uuid, text, boolean, text, text);`,
    );
    await queryRunner.query(
      `drop function if exists public.webhook_contact_lookup(uuid, text);`,
    );
    await queryRunner.query(
      `drop function if exists public.cadence_cancel_pending_for_contact(uuid, text);`,
    );
  }
}
