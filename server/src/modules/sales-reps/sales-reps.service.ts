import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantTxHost } from '../../common/tenant-tx.host';
import {
  BulkSalesRepsDto,
  ImportErpSalesRepsDto,
  UpsertSalesRepDto,
} from './dto/sales-rep.dto';
import { planErpImport, type ErpImportRep } from './sales-reps-import.util';
import {
  normalizeE164,
  normalizeVendedorKey,
  type DestinoRedirecionamento,
} from './sales-reps.util';

const REP_COLUMNS = `id, nome, aliases, phone_e164, email, user_id, active, departamento, is_default,
  nome_falado, destino_redirecionamento, vendedor_substituto_id, erp_funcionario_id, status_manual`;

export interface SalesRepRow {
  id: string;
  nome: string;
  aliases: string[];
  phone_e164: string | null;
  email: string | null;
  user_id: string | null;
  active: boolean;
  departamento: 'COMERCIAL' | 'FINANCEIRO';
  is_default: boolean;
  nome_falado: string | null;
  destino_redirecionamento: DestinoRedirecionamento;
  vendedor_substituto_id: string | null;
  erp_funcionario_id: number | null;
  status_manual: boolean;
}

@Injectable()
export class SalesRepsService {
  constructor(private readonly tx: TenantTxHost) {}

  list(accountId: string): Promise<SalesRepRow[]> {
    return this.tx.manager.query(
      `SELECT ${REP_COLUMNS}
         FROM public.sales_reps WHERE account_id = $1 ORDER BY departamento, is_default DESC, nome ASC`,
      [accountId],
    );
  }

  listPendencias(accountId: string) {
    return this.tx.manager.query(
      `SELECT id, departamento, vendedor_nome, vendedor_key, reason, campaign_id, fallback_number,
              occurrences, first_seen_at, last_seen_at
         FROM public.sales_rep_pendencias
        WHERE account_id = $1 AND resolved_at IS NULL
        ORDER BY last_seen_at DESC LIMIT 500`,
      [accountId],
    );
  }

  async create(accountId: string, dto: UpsertSalesRepDto): Promise<SalesRepRow> {
    const f = this.prepare(dto);
    const redirect = await this.resolveRedirect(accountId, null, f, dto);
    await this.assertErpIdFree(accountId, f.erpFuncionarioId, null);
    if (f.isDefault) await this.clearDefault(accountId, f.departamento, null);
    const rows = await this.tx.manager.query<SalesRepRow[]>(
      `INSERT INTO public.sales_reps
         (account_id, nome, aliases, match_keys, phone_e164, email, user_id, active,
          departamento, is_default, nome_falado, destino_redirecionamento,
          vendedor_substituto_id, erp_funcionario_id, status_manual)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING ${REP_COLUMNS}`,
      [accountId, f.nome, f.aliases, f.keys, f.phone, f.email, f.userId, f.active,
        f.departamento, f.isDefault, f.nomeFalado, redirect.destino, redirect.substitutoId,
        f.erpFuncionarioId, !f.active],
    );
    await this.resolvePendencias(accountId, f.keys, f.phone, f.departamento, f.isDefault, f.active);
    return rows[0];
  }

  /** Campo omitido é mantido; para apagar, envie null. */
  async update(accountId: string, id: string, dto: UpsertSalesRepDto): Promise<SalesRepRow> {
    const current = await this.find(accountId, id);
    const keep = <T>(value: T | undefined, saved: T) => (value === undefined ? saved : value);
    const f = this.prepare({
      ...dto,
      aliases: dto.aliases ?? current.aliases,
      phone: keep(dto.phone, current.phone_e164),
      email: keep(dto.email, current.email),
      userId: keep(dto.userId, current.user_id),
      nomeFalado: keep(dto.nomeFalado, current.nome_falado),
      active: dto.active ?? current.active,
      departamento: dto.departamento ?? current.departamento,
      isDefault: dto.isDefault ?? current.is_default,
      erpFuncionarioId: keep(dto.erpFuncionarioId, current.erp_funcionario_id),
    });
    const redirect = await this.resolveRedirect(accountId, current, f, dto);
    await this.assertErpIdFree(accountId, f.erpFuncionarioId, id);
    if (f.isDefault) await this.clearDefault(accountId, f.departamento, id);
    const statusManual = current.status_manual || f.active !== current.active;
    await this.tx.manager.query(
      `UPDATE public.sales_reps
          SET nome = $3, aliases = $4, match_keys = $5, phone_e164 = $6,
              email = $7, user_id = $8, active = $9,
              departamento = $10, is_default = $11, nome_falado = $12,
              destino_redirecionamento = $13, vendedor_substituto_id = $14,
              erp_funcionario_id = $15, status_manual = $16
        WHERE id = $1 AND account_id = $2`,
      [id, accountId, f.nome, f.aliases, f.keys, f.phone, f.email, f.userId, f.active,
        f.departamento, f.isDefault, f.nomeFalado, redirect.destino, redirect.substitutoId,
        f.erpFuncionarioId, statusManual],
    );
    await this.resolvePendencias(accountId, f.keys, f.phone, f.departamento, f.isDefault, f.active);
    return this.find(accountId, id);
  }

  async remove(accountId: string, id: string): Promise<{ ok: true }> {
    // Quem apontava para ele como substituto volta para a central.
    await this.tx.manager.query(
      `UPDATE public.sales_reps
          SET destino_redirecionamento = 'CENTRAL_COMERCIAL', vendedor_substituto_id = NULL
        WHERE account_id = $1 AND vendedor_substituto_id = $2`,
      [accountId, id],
    );
    await this.tx.manager.query(
      `DELETE FROM public.sales_reps WHERE id = $1 AND account_id = $2`,
      [id, accountId],
    );
    return { ok: true };
  }

  /**
   * Importação em massa por planilha: upsert por nome normalizado. Coluna vazia
   * não apaga o que já está cadastrado, e status e redirecionamento de quem já
   * existe não mudam.
   */
  async bulk(accountId: string, dto: BulkSalesRepsDto) {
    let created = 0;
    let updated = 0;
    const errors: { nome: string; error: string }[] = [];
    for (const item of dto.items) {
      try {
        const f = this.prepare(item);
        const existing = await this.tx.manager.query<SalesRepRow[]>(
          `SELECT ${REP_COLUMNS} FROM public.sales_reps
            WHERE account_id = $1 AND departamento = $3 AND $2 = ANY(match_keys)
            ORDER BY active ASC, (phone_e164 IS NOT NULL) DESC, created_at ASC LIMIT 1`,
          [accountId, normalizeVendedorKey(f.nome), f.departamento],
        );
        const rep = existing[0];
        if (rep) {
          await this.update(accountId, rep.id, {
            nome: rep.nome,
            aliases: [...new Set([...rep.aliases, ...f.aliases])],
            phone: item.phone?.trim() || rep.phone_e164,
            email: item.email?.trim() || rep.email,
            userId: item.userId ?? rep.user_id,
            nomeFalado: item.nomeFalado?.trim() || rep.nome_falado,
            departamento: rep.departamento,
            isDefault: item.isDefault ?? rep.is_default,
          });
          updated++;
        } else {
          await this.create(accountId, item);
          created++;
        }
      } catch (err) {
        errors.push({ nome: item.nome, error: (err as Error).message });
      }
    }
    return { created, updated, errors };
  }

  /** Sincronização com o ERP — as regras estão em `planErpImport`. */
  async importFromErp(accountId: string, dto: ImportErpSalesRepsDto) {
    const existing = await this.tx.manager.query<ErpImportRep[]>(
      `SELECT id, nome, aliases, match_keys, nome_falado, phone_e164, departamento, is_default,
              active, destino_redirecionamento, vendedor_substituto_id, erp_funcionario_id,
              status_manual
         FROM public.sales_reps WHERE account_id = $1
        ORDER BY created_at ASC FOR UPDATE`,
      [accountId],
    );
    const plan = planErpImport(existing, dto.items);

    for (const u of plan.update) {
      await this.tx.manager.query(
        `UPDATE public.sales_reps
            SET erp_funcionario_id = $3, aliases = $4, match_keys = $5, active = $6
          WHERE id = $1 AND account_id = $2`,
        [u.id, accountId, u.erpFuncionarioId, u.aliases, u.matchKeys, u.active],
      );
      if (!u.active) {
        await this.resolvePendencias(accountId, u.matchKeys, null, 'COMERCIAL', false, false);
      }
    }
    for (const c of plan.create) {
      const keys = [normalizeVendedorKey(c.nome)];
      await this.tx.manager.query(
        `INSERT INTO public.sales_reps
           (account_id, nome, match_keys, active, erp_funcionario_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [accountId, c.nome, keys, c.active, c.erpFuncionarioId],
      );
      if (!c.active) {
        await this.resolvePendencias(accountId, keys, null, 'COMERCIAL', false, false);
      }
    }

    return {
      criados: plan.create.length,
      criados_desligados: plan.create.filter((c) => !c.active).length,
      atualizados: plan.update.length,
      sem_alteracao: plan.semAlteracao,
      desativados: plan.desativados,
      mantidos_desligados: plan.mantidosDesligados,
      erros: plan.erros,
      avisos: plan.avisos,
    };
  }

  private async find(accountId: string, id: string): Promise<SalesRepRow> {
    const rows = await this.tx.manager.query<SalesRepRow[]>(
      `SELECT ${REP_COLUMNS} FROM public.sales_reps WHERE id = $1 AND account_id = $2`,
      [id, accountId],
    );
    if (!rows[0]) throw new NotFoundException('Vendedor não encontrado.');
    return rows[0];
  }

  private async assertErpIdFree(accountId: string, erpId: number | null, exceptId: string | null) {
    if (erpId === null) return;
    const rows = await this.tx.manager.query<{ nome: string }[]>(
      `SELECT nome FROM public.sales_reps
        WHERE account_id = $1 AND erp_funcionario_id = $2 AND ($3::uuid IS NULL OR id <> $3)
        LIMIT 1`,
      [accountId, erpId, exceptId],
    );
    if (rows[0]) {
      throw new BadRequestException(`O código ${erpId} do ERP já é de "${rows[0].nome}".`);
    }
  }

  /** Valida status e redirecionamento; devolve o que deve ser gravado. */
  private async resolveRedirect(
    accountId: string,
    current: SalesRepRow | null,
    f: { active: boolean; isDefault: boolean; departamento: string },
    dto: UpsertSalesRepDto,
  ): Promise<{ destino: DestinoRedirecionamento; substitutoId: string | null }> {
    if (!f.active && f.isDefault) {
      throw new BadRequestException(
        'O atendente padrão não pode ser desligado. Defina outro padrão antes.',
      );
    }
    const central = { destino: 'CENTRAL_COMERCIAL' as const, substitutoId: null };
    // Ativo não redireciona; cobrança sempre vai para o padrão do financeiro.
    if (f.active || f.departamento !== 'COMERCIAL') return central;

    const destino =
      dto.destinoRedirecionamento ?? current?.destino_redirecionamento ?? 'CENTRAL_COMERCIAL';
    if (destino === 'CENTRAL_COMERCIAL') return central;

    const substitutoId =
      dto.vendedorSubstitutoId === undefined
        ? (current?.vendedor_substituto_id ?? null)
        : dto.vendedorSubstitutoId;
    if (!substitutoId) {
      throw new BadRequestException('Escolha o vendedor substituto.');
    }
    if (substitutoId === current?.id) {
      throw new BadRequestException('O substituto precisa ser outro vendedor.');
    }
    // Só exige substituto ativo quando a escolha é nova: um substituto desligado
    // depois não pode travar a edição deste cadastro (o roteamento cai na central).
    const isNewChoice =
      !current || current.active || current.vendedor_substituto_id !== substitutoId;
    const substitute = await this.find(accountId, substitutoId);
    if (isNewChoice && (!substitute.active || substitute.departamento !== 'COMERCIAL')) {
      throw new BadRequestException('O substituto precisa ser um vendedor comercial ativo.');
    }
    return { destino, substitutoId };
  }

  private prepare(dto: UpsertSalesRepDto) {
    const nome = dto.nome.trim();
    const aliases = (dto.aliases ?? []).map((a) => a.trim()).filter(Boolean);
    const keys = [
      ...new Set([nome, ...aliases].map(normalizeVendedorKey).filter(Boolean)),
    ];
    if (keys.length === 0) throw new BadRequestException('Nome inválido.');
    let phone: string | null = null;
    if (dto.phone != null && dto.phone.trim() !== '') {
      phone = normalizeE164(dto.phone);
      if (!phone) throw new BadRequestException(`Telefone inválido: "${dto.phone}".`);
    }
    const departamento = dto.departamento ?? 'COMERCIAL';
    const isDefault = dto.isDefault ?? false;
    if (isDefault && !phone) {
      throw new BadRequestException('Atendente padrão precisa de telefone.');
    }
    return {
      departamento,
      isDefault,
      nomeFalado: dto.nomeFalado?.trim() || null,
      nome,
      aliases,
      keys,
      phone,
      email: dto.email?.trim() || null,
      userId: dto.userId ?? null,
      active: dto.active ?? true,
      erpFuncionarioId: dto.erpFuncionarioId ?? null,
    };
  }

  /** Só um atendente padrão ativo por conta+departamento (índice único parcial no banco). */
  private async clearDefault(accountId: string, departamento: string, exceptId: string | null) {
    await this.tx.manager.query(
      `UPDATE public.sales_reps SET is_default = false
        WHERE account_id = $1 AND departamento = $2 AND is_default
          AND ($3::uuid IS NULL OR id <> $3)`,
      [accountId, departamento, exceptId],
    );
  }

  /**
   * Cadastrou/atualizou com telefone → fecha as pendências desse vendedor; desligado
   * também fecha (a ligação agora tem destino definido); padrão → fecha sem_atendente_padrao.
   */
  private async resolvePendencias(
    accountId: string,
    keys: string[],
    phone: string | null,
    departamento: string,
    isDefault: boolean,
    active: boolean,
  ) {
    if (!phone && active) return;
    await this.tx.manager.query(
      `UPDATE public.sales_rep_pendencias SET resolved_at = now()
        WHERE account_id = $1 AND resolved_at IS NULL
          AND ((departamento = $3 AND vendedor_key = ANY($2))
               OR ($4 AND departamento = $3 AND reason = 'sem_atendente_padrao'))`,
      [accountId, keys, departamento, isDefault],
    );
  }
}
