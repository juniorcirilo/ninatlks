import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vendedores desligados e redirecionamento da transferência.
 *
 * O status continua em `sales_reps.active` (false = desligado/demitido): não há
 * uma segunda coluna de status para divergir dele. Quem é desligado continua
 * cadastrado, para o roteamento reconhecer o nome que o ERP ainda manda no lead
 * e mandar a ligação para outro destino.
 *
 * `status_manual` marca que o status foi decidido por alguém no uTalks — a
 * sincronização com o ERP não passa por cima.
 *
 * `call_transfers` é a trilha de auditoria das transferências pedidas pela IA.
 *
 * Só adiciona colunas, índices e uma tabela: nenhum dado existente é alterado.
 */
export class SalesRepsDesligamento20261201150000 implements MigrationInterface {
  name = 'SalesRepsDesligamento20261201150000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table public.sales_reps
  add column destino_redirecionamento text not null default 'CENTRAL_COMERCIAL',
  add column vendedor_substituto_id uuid,
  add column erp_funcionario_id integer,
  add column status_manual boolean not null default false;
`);
    await queryRunner.query(`
alter table public.sales_reps
  add constraint sales_reps_destino_check
    check (destino_redirecionamento in ('CENTRAL_COMERCIAL','VENDEDOR_SUBSTITUTO')),
  add constraint sales_reps_substituto_obrigatorio_check
    check (destino_redirecionamento <> 'VENDEDOR_SUBSTITUTO' or vendedor_substituto_id is not null),
  add constraint sales_reps_substituto_proprio_check
    check (vendedor_substituto_id is distinct from id),
  add constraint sales_reps_id_account_uq unique (id, account_id);
`);
    // FK composta: o substituto precisa ser da mesma conta.
    await queryRunner.query(`
alter table public.sales_reps
  add constraint sales_reps_substituto_fk
    foreign key (vendedor_substituto_id, account_id)
    references public.sales_reps (id, account_id);
`);
    await queryRunner.query(`
create unique index sales_reps_erp_funcionario_uq
  on public.sales_reps(account_id, erp_funcionario_id)
  where erp_funcionario_id is not null;
`);
    await queryRunner.query(`
create table public.call_transfers (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  voice_call_id uuid not null unique references public.voice_calls(id) on delete cascade,
  original_sales_rep_id uuid references public.sales_reps(id) on delete set null,
  target_sales_rep_id uuid references public.sales_reps(id) on delete set null,
  target_phone text,
  target_nome text,
  redirect_reason text check (redirect_reason in ('vendedor_desligado')),
  motivo text,
  created_at timestamptz not null default now()
);
`);
    await queryRunner.query(`
create index call_transfers_account_idx on public.call_transfers(account_id, created_at desc);
`);
    await queryRunner.query(
      `alter table public.call_transfers enable row level security;`,
    );
    await queryRunner.query(`create policy "call_transfers_select_member" on public.call_transfers
       for select to authenticated
       using (is_account_member(auth.uid(), account_id))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table if exists public.call_transfers;`);
    await queryRunner.query(
      `drop index if exists public.sales_reps_erp_funcionario_uq;`,
    );
    await queryRunner.query(`
alter table public.sales_reps
  drop constraint if exists sales_reps_substituto_fk,
  drop constraint if exists sales_reps_id_account_uq,
  drop constraint if exists sales_reps_substituto_proprio_check,
  drop constraint if exists sales_reps_substituto_obrigatorio_check,
  drop constraint if exists sales_reps_destino_check,
  drop column status_manual,
  drop column erp_funcionario_id,
  drop column vendedor_substituto_id,
  drop column destino_redirecionamento;
`);
  }
}
