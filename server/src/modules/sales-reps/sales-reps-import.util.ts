import { normalizeVendedorKey, type RoutingRep } from './sales-reps.util';

/** Vendedor como o ERP manda. */
export interface ErpVendedor {
  erp_funcionario_id: number;
  nome: string;
  status_erp: unknown;
}

export type ErpImportRep = RoutingRep & { status_manual: boolean };

export interface ErpImportCreate {
  erpFuncionarioId: number;
  nome: string;
  active: boolean;
}

export interface ErpImportUpdate {
  id: string;
  erpFuncionarioId: number;
  aliases: string[];
  matchKeys: string[];
  active: boolean;
}

export interface ErpImportPlan {
  create: ErpImportCreate[];
  update: ErpImportUpdate[];
  /** Passaram de ativo a desligado nesta sincronização. */
  desativados: string[];
  semAlteracao: number;
  /** Ativos no ERP, mas desligados no uTalks: continuam desligados. */
  mantidosDesligados: string[];
  erros: { nome: string; error: string }[];
  avisos: string[];
}

const ATIVO = ['ativo', 'a', '1', 'true', 'sim', 's', 'trabalhando'];
const INATIVO = [
  'inativo',
  'i',
  '0',
  'false',
  'nao',
  'n',
  'demitido',
  'desligado',
  'd',
  'rescindido',
];

/** null = valor desconhecido: melhor recusar a linha do que adivinhar quem saiu. */
export function erpStatusAtivo(status: unknown): boolean | null {
  const s = normalizeVendedorKey(
    typeof status === 'string' ||
      typeof status === 'number' ||
      typeof status === 'boolean'
      ? String(status)
      : '',
  );
  if (ATIVO.includes(s)) return true;
  if (INATIVO.includes(s)) return false;
  return null;
}

/** "SORAYA CAPONI UEHARA" e "Soraya Caponi" provavelmente são a mesma pessoa. */
function looksLikeSamePerson(a: string, b: string): boolean {
  const [short, long] = [a.split(' '), b.split(' ')].sort(
    (x, y) => x.length - y.length,
  );
  return short.length >= 2 && short.every((t) => long.includes(t));
}

/**
 * Decide o que a sincronização faz, sem tocar no banco.
 *
 * O ERP só manda código, nome e situação. Telefone, nome falado, padrão e regra
 * de redirecionamento são do uTalks e nunca são alterados aqui. A sincronização
 * pode desligar um vendedor, mas NUNCA reativa: isso é decisão de quem opera.
 */
export function planErpImport(
  existing: ErpImportRep[],
  items: ErpVendedor[],
): ErpImportPlan {
  const plan: ErpImportPlan = {
    create: [],
    update: [],
    desativados: [],
    semAlteracao: 0,
    mantidosDesligados: [],
    erros: [],
    avisos: [],
  };
  const seen = new Set<number>();
  /** Cadastros já ligados a uma linha desta carga. */
  const claimed = new Set<string>();
  const matched: {
    rep: ErpImportRep;
    item: ErpVendedor;
    nome: string;
    ativo: boolean;
  }[] = [];
  const unmatched: { item: ErpVendedor; nome: string; ativo: boolean }[] = [];

  const valid = items.flatMap((item) => {
    const nome = item.nome.trim().replace(/\s+/g, ' ');
    const ativo = erpStatusAtivo(item.status_erp);
    let error: string | null = null;
    if (!normalizeVendedorKey(nome)) error = 'Nome inválido.';
    else if (ativo === null)
      error = `status_erp não reconhecido: "${String(item.status_erp)}".`;
    else if (seen.has(item.erp_funcionario_id)) {
      error = `erp_funcionario_id ${item.erp_funcionario_id} repetido na carga.`;
    }
    if (error || ativo === null) {
      plan.erros.push({ nome: item.nome, error: error ?? 'Linha inválida.' });
      return [];
    }
    seen.add(item.erp_funcionario_id);
    return [{ item, nome, ativo }];
  });

  // Primeiro quem já está ligado pelo código, para o casamento por nome não tomar o lugar.
  const pendingByName = valid.filter((v) => {
    const rep = existing.find(
      (r) => r.erp_funcionario_id === v.item.erp_funcionario_id,
    );
    if (!rep) return true;
    claimed.add(rep.id);
    matched.push({ rep, ...v });
    return false;
  });

  for (const v of pendingByName) {
    const key = normalizeVendedorKey(v.nome);
    const candidates = existing
      .filter(
        (r) =>
          r.erp_funcionario_id === null &&
          !claimed.has(r.id) &&
          r.match_keys.includes(key),
      )
      .sort(
        (a, b) =>
          Number(a.departamento !== 'COMERCIAL') -
            Number(b.departamento !== 'COMERCIAL') ||
          Number(a.active) - Number(b.active) ||
          Number(!a.phone_e164) - Number(!b.phone_e164),
      );
    const rep = candidates[0];
    if (!rep) {
      unmatched.push(v);
      continue;
    }
    if (candidates.length > 1) {
      plan.avisos.push(
        `"${v.nome}": há ${candidates.length} cadastros com esse nome; o código do ERP foi ligado a "${rep.nome}".`,
      );
    }
    claimed.add(rep.id);
    matched.push({ rep, ...v });
  }

  for (const { rep, item, nome, ativo } of matched) {
    const key = normalizeVendedorKey(nome);
    const newAlias = !rep.match_keys.includes(key);
    let active = rep.active;

    if (rep.active && !ativo) {
      if (rep.is_default) {
        plan.avisos.push(
          `"${rep.nome}" está inativo no ERP, mas é o atendente padrão: defina outro padrão e marque-o como desligado.`,
        );
      } else if (rep.status_manual) {
        plan.avisos.push(
          `"${rep.nome}" está inativo no ERP, mas foi mantido ativo por ajuste manual no uTalks.`,
        );
      } else {
        active = false;
        plan.desativados.push(rep.nome);
        const dependents = existing.filter(
          (r) => r.vendedor_substituto_id === rep.id,
        );
        if (dependents.length > 0) {
          plan.avisos.push(
            `"${rep.nome}" era substituto de ${dependents.map((r) => r.nome).join(', ')}: essas ligações vão para a Central Comercial.`,
          );
        }
      }
    } else if (!rep.active && ativo) {
      plan.mantidosDesligados.push(rep.nome);
    }

    if (
      rep.erp_funcionario_id === item.erp_funcionario_id &&
      !newAlias &&
      active === rep.active
    ) {
      plan.semAlteracao++;
      continue;
    }
    plan.update.push({
      id: rep.id,
      erpFuncionarioId: item.erp_funcionario_id,
      aliases: newAlias ? [...rep.aliases, nome] : rep.aliases,
      matchKeys: newAlias ? [...rep.match_keys, key] : rep.match_keys,
      active,
    });
  }

  for (const { item, nome, ativo } of unmatched) {
    const key = normalizeVendedorKey(nome);
    const similar = existing.find((r) =>
      r.match_keys.some((k) => looksLikeSamePerson(k, key)),
    );
    if (similar) {
      plan.avisos.push(
        similar.match_keys.includes(key)
          ? `"${nome}" (código ${item.erp_funcionario_id}) tem o mesmo nome de "${similar.nome}", que já tem outro código no ERP.`
          : `"${nome}" (código ${item.erp_funcionario_id}) parece ser "${similar.nome}". Se for a mesma pessoa, apague o cadastro novo e informe o código do ERP no antigo.`,
      );
    }
    plan.create.push({
      erpFuncionarioId: item.erp_funcionario_id,
      nome,
      active: ativo,
    });
  }

  return plan;
}
