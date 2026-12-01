import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dois itens do tier PRÓXIMO da auditoria de 2026-11-11:
 *
 * 1. Promessa de pagamento com data — a transcrição da ligação de cobrança
 *    pode trazer "vou pagar dia 20/11" (ver CallClassificationService,
 *    Briefing.promised_payment_date). `cobranca_titulo_register_promise`
 *    grava isso no título mais atrasado do cliente e empurra o
 *    `dispatch_after` das tentativas de cobrança ainda na fila para depois
 *    da data prometida (com 1 dia de folga e um teto de 60 dias — uma
 *    extração ruim da IA não pode travar a cobrança por tempo indefinido).
 *
 * 2. Alertas proativos de saúde de campanha — hoje só existe reconciliação
 *    silenciosa de contatos presos (reconcileStuckContacts). Esta migration
 *    adiciona `campaign_health_alert_tick`, mesmo padrão do
 *    `rate_limit_alert_tick` (20260720150000-JobsCrossAccountBypass.ts):
 *    insere em `notifications` (1 por admin, no máx. 1/hora por campanha)
 *    quando (a) uma campanha rodando teve <15% de atendimento nas últimas 2h
 *    com volume mínimo de 10 tentativas, ou (b) uma campanha rodando tem
 *    contato na fila há mais de 30min sem nenhuma ligação em voo — sinal de
 *    fila travada, não de fila grande.
 */
export class PromisedPaymentAndCampaignHealthAlerts20261111130000
  implements MigrationInterface
{
  name = 'PromisedPaymentAndCampaignHealthAlerts20261111130000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table public.cobranca_titulos
  add column if not exists promessa_pagamento_data date,
  add column if not exists promessa_pagamento_registrada_em timestamptz;
`);

    await queryRunner.query(`
create or replace function public.cobranca_titulo_register_promise(
  _account_id uuid,
  _contact_id uuid,
  _promise_date date
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_titulo_id uuid;
  v_safe_date date;
  v_dispatch_after timestamptz;
  v_moved integer;
begin
  -- Teto de 60 dias: uma data mal extraída da transcrição não pode travar a
  -- cobrança por tempo indefinido. Data no passado é ignorada (vira hoje).
  v_safe_date := least(greatest(_promise_date, current_date), current_date + 60);
  v_dispatch_after := (v_safe_date + interval '1 day');

  update public.cobranca_titulos
     set promessa_pagamento_data = v_safe_date,
         promessa_pagamento_registrada_em = now(),
         updated_at = now()
   where id = (
     select id from public.cobranca_titulos
      where account_id = _account_id and contact_id = _contact_id
      order by dias_em_atraso desc nulls last
      limit 1
   )
  returning id into v_titulo_id;

  if v_titulo_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_titulo_for_contact');
  end if;

  with moved as (
    update public.voice_campaign_contacts vcc
       set dispatch_after = greatest(vcc.dispatch_after, v_dispatch_after),
           last_error = 'Cliente prometeu pagar em ' || v_safe_date::text,
           updated_at = now()
     where vcc.contact_id = _contact_id
       and vcc.account_id = _account_id
       and vcc.status = 'queued'
       and vcc.campaign_id in (
         select vc.id from public.voice_campaigns vc
         join public.contact_lists cl on cl.id = vc.source_list_id
         join public.agent_personas ap on cl.external_key = 'agent:' || ap.id::text
         where ap.account_id = _account_id and ap.document_kind = 'cobranca'
       )
    returning 1
  )
  select count(*) into v_moved from moved;

  return jsonb_build_object('ok', true, 'titulo_id', v_titulo_id, 'promise_date', v_safe_date, 'contacts_rescheduled', v_moved);
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.cobranca_titulo_register_promise(uuid, uuid, date) from public;
`);
    await queryRunner.query(`
grant execute on function public.cobranca_titulo_register_promise(uuid, uuid, date) to authenticated, service_role;
`);

    await queryRunner.query(`
create or replace function public.campaign_health_alert_tick()
returns table (account_id uuid, campaign_id uuid, alert_kind text)
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_admin uuid;
  v_existing int;
begin
  -- (a) taxa de atendimento caiu — volume mínimo de 10 pra não alarmar com
  -- amostra pequena (uma campanha nova com 2 tentativas e 0 atendidas não é
  -- sinal de nada).
  for r in
    select vc.account_id, vc.id as campaign_id, vc.name,
           count(*) as total, count(*) filter (where vcc.outcome = 'answered') as answered
      from public.voice_campaigns vc
      join public.voice_campaign_contacts vcc on vcc.campaign_id = vc.id
     where vc.status = 'running'
       and vcc.finished_at >= now() - interval '2 hours'
     group by vc.account_id, vc.id, vc.name
    having count(*) >= 10
       and count(*) filter (where vcc.outcome = 'answered')::numeric / count(*) < 0.15
  loop
    select user_id into v_admin from public.user_roles
      where user_roles.account_id = r.account_id and role = 'admin' limit 1;
    if v_admin is null then continue; end if;

    select count(*) into v_existing from public.notifications n
      where n.account_id = r.account_id and n.user_id = v_admin and n.kind = 'campaign_answer_rate_drop'
        and (n.metadata ->> 'campaign_id') = r.campaign_id::text
        and n.created_at >= now() - interval '1 hour';
    if v_existing > 0 then continue; end if;

    insert into public.notifications (account_id, user_id, kind, title, body, link_to, metadata)
    values (
      r.account_id, v_admin, 'campaign_answer_rate_drop',
      'Taxa de atendimento baixa — ' || r.name,
      'Só ' || round(r.answered::numeric / r.total * 100) || '% das ' || r.total || ' ligações das últimas 2h foram atendidas.',
      '/campanhas',
      jsonb_build_object('campaign_id', r.campaign_id, 'total', r.total, 'answered', r.answered)
    );

    account_id := r.account_id; campaign_id := r.campaign_id; alert_kind := 'campaign_answer_rate_drop';
    return next;
  end loop;

  -- (b) fila travada — tem fila vencida há mais de 30min e nada em voo.
  for r in
    select vc.account_id, vc.id as campaign_id, vc.name
      from public.voice_campaigns vc
     where vc.status = 'running'
       and exists (
         select 1 from public.voice_campaign_contacts vcc
          where vcc.campaign_id = vc.id and vcc.status = 'queued'
            and vcc.dispatch_after < now() - interval '30 minutes'
       )
       and not exists (
         select 1 from public.voice_campaign_contacts vcc2
          where vcc2.campaign_id = vc.id
            and vcc2.status in ('placed', 'ringing', 'connected', 'escalated')
       )
  loop
    select user_id into v_admin from public.user_roles
      where user_roles.account_id = r.account_id and role = 'admin' limit 1;
    if v_admin is null then continue; end if;

    select count(*) into v_existing from public.notifications n
      where n.account_id = r.account_id and n.user_id = v_admin and n.kind = 'campaign_queue_stuck'
        and (n.metadata ->> 'campaign_id') = r.campaign_id::text
        and n.created_at >= now() - interval '1 hour';
    if v_existing > 0 then continue; end if;

    insert into public.notifications (account_id, user_id, kind, title, body, link_to, metadata)
    values (
      r.account_id, v_admin, 'campaign_queue_stuck',
      'Fila travada — ' || r.name,
      'Esta campanha tem contatos na fila há mais de 30 minutos sem nenhuma ligação em andamento.',
      '/campanhas',
      jsonb_build_object('campaign_id', r.campaign_id)
    );

    account_id := r.account_id; campaign_id := r.campaign_id; alert_kind := 'campaign_queue_stuck';
    return next;
  end loop;
end;
$$;
`);
    await queryRunner.query(`
revoke all on function public.campaign_health_alert_tick() from public;
`);
    await queryRunner.query(`
grant execute on function public.campaign_health_alert_tick() to authenticated, service_role;
`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `drop function if exists public.campaign_health_alert_tick();`,
    );
    await queryRunner.query(
      `drop function if exists public.cobranca_titulo_register_promise(uuid, uuid, date);`,
    );
    await queryRunner.query(`
alter table public.cobranca_titulos
  drop column if exists promessa_pagamento_data,
  drop column if exists promessa_pagamento_registrada_em;
`);
  }
}
