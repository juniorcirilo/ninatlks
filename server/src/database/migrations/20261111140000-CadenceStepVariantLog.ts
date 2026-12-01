import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tier DEPOIS #11 da auditoria de 2026-11-11 — A/B testing por step de
 * cadência. Um step de WhatsApp pode trazer `variants: [{key, message,
 * weight?}]` em vez de `message` único (CadenceStepDto); cadence-tick
 * sorteia uma variante por peso a cada execução e grava o resultado aqui.
 * `cadence_variant_metrics` (CadencesService) agrega sent/failed por
 * (step_index, variant_key) pra tela de /follow-ups.
 */
export class CadenceStepVariantLog20261111140000 implements MigrationInterface {
  name = 'CadenceStepVariantLog20261111140000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table if not exists public.cadence_step_variant_log (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.accounts(id) on delete cascade,
  cadence_id uuid not null references public.follow_up_cadences(id) on delete cascade,
  execution_id uuid not null,
  step_index smallint not null,
  variant_key text not null,
  outcome text not null check (outcome in ('sent','failed')),
  created_at timestamptz not null default now()
);
`);
    await queryRunner.query(`
create index if not exists idx_cadence_variant_log_cadence
  on public.cadence_step_variant_log(cadence_id, step_index, variant_key);
`);
    await queryRunner.query(`
alter table public.cadence_step_variant_log enable row level security;
`);
    await queryRunner.query(`
create policy "cadence_variant_log_select_member" on public.cadence_step_variant_log
  for select to authenticated using (is_account_member(auth.uid(), account_id));
`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `drop table if exists public.cadence_step_variant_log;`,
    );
  }
}
