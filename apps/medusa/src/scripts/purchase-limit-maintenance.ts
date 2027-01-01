import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ExecArgs, MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { PURCHASE_LIMIT_MODULE } from '../modules/purchase-limit';
import type { default as PurchaseLimitModuleService, OrderFacts } from '../modules/purchase-limit/service';
import {
  listCandidateOrderIds,
  readOriginalOrderFacts,
  type OrderCursor,
} from '../workflows/purchase-limit/read-order-facts';

type Page = { through: Date; after?: OrderCursor; batchSize: number };
type Backfill = Page & { apply: boolean; confirm?: string };

// 하나의 cutoff를 고정하고 cursor가 null이 될 때까지 같은 인자로 재개한다.
// PostgreSQL keyset 시각은 마이크로초가 유효하므로 JS Date로 변환해 전달하지 않는다.
function utcMicros(value: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/.exec(value);
  const date = new Date(value);
  if (!match || !(date.getTime() > 0) || date.toISOString().slice(0, 19) !== match[1]) {
    throw new Error('Invalid UTC timestamp');
  }
  return match[1] + '.' + (match[2] ?? '').padEnd(6, '0');
}

function validatePage({ through, after, batchSize }: Page) {
  if (
    !(through instanceof Date) ||
    !(through.getTime() > 0 && through.getTime() <= Date.now()) ||
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000
  ) {
    throw new Error('Invalid purchase limit cutoff or batch size');
  }
  if (
    after !== undefined &&
    (!after ||
      typeof after.id !== 'string' ||
      !after.id.trim() ||
      typeof after.createdAt !== 'string' ||
      utcMicros(after.createdAt) > utcMicros(through.toISOString()))
  ) {
    throw new Error('Invalid purchase limit cursor');
  }
}

async function compareOrder(facts: OrderFacts, container: MedusaContainer) {
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const { rows } = await pg.raw(
    `SELECT order_id, cart_id, almond_user_id, master_id, quantity, status, release_reason
       FROM purchase_limit_claim WHERE deleted_at IS NULL
       AND (order_id = ? OR (cart_id = ? AND status = 'RESERVED'))`,
    [facts.orderId, facts.cartId],
  );
  if (!rows.length) return 'missing';
  const expected = new Map(facts.masters.map(({ masterId, quantity }) => [masterId, quantity]));
  for (const row of rows) {
    if (
      row.order_id !== facts.orderId ||
      row.cart_id !== facts.cartId ||
      row.almond_user_id !== facts.almondUserId ||
      expected.get(row.master_id) !== row.quantity ||
      (facts.canceledAt
        ? row.status !== 'RELEASED' || row.release_reason !== 'order_canceled'
        : row.status !== 'CONFIRMED')
    ) {
      return 'mismatched';
    }
    expected.delete(row.master_id);
  }
  return expected.size ? 'mismatched' : 'already';
}

export async function backfillPurchaseLimit(input: Backfill, container: MedusaContainer) {
  const { through, after, batchSize, apply, confirm } = input;
  validatePage(input);
  if (apply && confirm !== 'backfill-purchase-limit') throw new Error('Explicit backfill confirmation required');
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const ledger = apply ? container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE) : null;
  const { orderIds, cursor } = await listCandidateOrderIds({ through, after, batchSize }, container);
  const counts = {
    scanned: orderIds.length,
    applied: 0,
    already: 0,
    missing: 0,
    mismatched: 0,
    excluded: 0,
    unresolved: 0,
  };
  for (const orderId of orderIds) {
    const source = await readOriginalOrderFacts(orderId, container);
    if (source.kind !== 'eligible') {
      counts[source.kind]++;
      if (source.kind === 'unresolved') logger.warn(`[purchase-limit] order=${orderId} unresolved=${source.reason}`);
      continue;
    }
    const outcome = ledger
      ? await ledger.upsertHistoricalOrder(source.facts)
      : await compareOrder(source.facts, container);
    counts[outcome === 'conflict' ? 'unresolved' : outcome]++;
    if (outcome !== 'already' && outcome !== 'applied') logger.warn(`[purchase-limit] order=${orderId} ${outcome}`);
  }
  return { ...counts, cursor };
}

export async function auditPurchaseLimit(page: Page, container: MedusaContainer) {
  const { cursor, ...counts } = await backfillPurchaseLimit({ ...page, apply: false }, container);
  return { ...counts, nextCursor: cursor };
}

// 완료 시각, 끊어진 링크, 실행 기록 누락만으로 실패를 입증할 수 없다. 이 경로는 항상 조회 전용이다.
export async function reportReservations(page: Page, container: MedusaContainer) {
  validatePage(page);
  const { through, after, batchSize } = page;
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const { rows } = await pg.raw(
    `WITH batches AS (
       SELECT cart_id, attempt_id, created_at, array_agg(id ORDER BY id) AS claim_ids
       FROM purchase_limit_claim
       WHERE deleted_at IS NULL AND status = 'RESERVED' AND created_at <= ?
         ${after ? 'AND (created_at, cart_id) > (?, ?)' : ''}
       GROUP BY created_at, cart_id, attempt_id ORDER BY created_at, cart_id LIMIT ?
     )
     SELECT b.cart_id, b.attempt_id, b.claim_ids,
       to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
       c.id IS NOT NULL AS cart_exists, c.completed_at, w.state AS workflow_state,
       ARRAY(SELECT oc.order_id FROM order_cart oc WHERE oc.cart_id = b.cart_id AND oc.deleted_at IS NULL) AS linked_orders,
       ARRAY(SELECT o.id FROM order_cart oc JOIN "order" o ON o.id = oc.order_id AND o.deleted_at IS NULL
             WHERE oc.cart_id = b.cart_id AND oc.deleted_at IS NULL) AS live_orders,
       ARRAY(SELECT pc.status FROM cart_payment_collection cp JOIN payment_collection pc
             ON pc.id = cp.payment_collection_id AND pc.deleted_at IS NULL
             WHERE cp.cart_id = b.cart_id AND cp.deleted_at IS NULL) AS payment_states,
       ARRAY(SELECT ps.status FROM cart_payment_collection cp JOIN payment_session ps
             ON ps.payment_collection_id = cp.payment_collection_id AND ps.deleted_at IS NULL
             WHERE cp.cart_id = b.cart_id AND cp.deleted_at IS NULL) AS payment_session_states
     FROM batches b LEFT JOIN cart c ON c.id = b.cart_id AND c.deleted_at IS NULL
     LEFT JOIN workflow_execution w ON w.run_id = b.attempt_id
       AND w.workflow_id = 'complete-cart' AND w.deleted_at IS NULL
       AND (w.transaction_id IN (b.cart_id, 'recover:' || b.cart_id, 'bank-transfer-recovery:' || b.cart_id)
            OR starts_with(w.transaction_id, 'manual-recover:' || b.cart_id || ':'))
     ORDER BY b.created_at, b.cart_id`,
    [through, ...(after ? [after.createdAt, after.id] : []), batchSize],
  );
  const last = rows[rows.length - 1];
  return { unresolved: rows.length, rows, cursor: last ? { createdAt: last.created_at, id: last.cart_id } : null };
}

/**
 * medusa exec ./src/scripts/purchase-limit-maintenance.ts -- --through=<UTC ISO> [--mode=audit|reservations|backfill]
 * [--after='<JSON cursor>'] [--batch-size=100] [--apply --confirm=backfill-purchase-limit]
 * 이미 생성된 단일 주문 복구는 --mode=repair --apply --confirm=repair-purchase-limit
 * --order=... --cart=... --attempt=... --claims=plc_a,plc_b --expected=RESERVED --evidence=INC-470
 * 주문 생성 실패가 입증된 선점 해제는 --mode=release-failed --apply --confirm=release-failed-purchase-limit
 * --cart=... --attempt=... --claims=plc_a,plc_b --expected=RESERVED --evidence=INC-470
 */
export default async function maintenance({ container, args }: ExecArgs) {
  // Medusa 2.24.3의 yargs는 -- 뒤 옵션을 argv._에 넣고 ExecArgs.args에는 빈 배열을 전달한다.
  // 이 스크립트를 직접 실행한 경우에만 명시적 구분자 뒤의 인자를 복원한다.
  const [, , command, file, separator, ...suffix] = process.argv;
  if (!args?.length && command === 'exec' && file && resolve(file) === __filename && separator === '--') {
    args = suffix;
  }
  const str = { type: 'string' } as const;
  const { values: flags, tokens } = parseArgs({
    args: args ?? [],
    tokens: true,
    options: {
      mode: str,
      through: str,
      after: str,
      'batch-size': str,
      apply: { type: 'boolean' },
      confirm: str,
      order: str,
      cart: str,
      attempt: str,
      claims: str,
      expected: str,
      evidence: str,
    },
  });
  if (tokens.length !== Object.keys(flags).length) throw new Error('Duplicate purchase limit option');
  const { mode = 'audit', apply = false, confirm, order, cart, attempt, claims, expected, evidence } = flags;
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  if (mode === 'repair' || mode === 'release-failed') {
    const ids = claims?.split(',') ?? [];
    if (
      !apply ||
      confirm !== `${mode}-purchase-limit` ||
      expected !== 'RESERVED' ||
      !cart?.trim() ||
      !attempt?.trim() ||
      !ids.length ||
      ids.some((id) => !id.trim()) ||
      new Set(ids).size !== ids.length ||
      !evidence ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(evidence) ||
      flags.through ||
      flags.after ||
      flags['batch-size']
    ) {
      throw new Error('Purchase limit correction requires explicit approval, evidence and exact RESERVED batch');
    }

    if (mode === 'release-failed') {
      if (order !== undefined) throw new Error('Failed checkout release does not accept an order ID');

      const ledger = container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE);
      const outcome = await container
        .resolve(Modules.LOCKING)
        .execute(
          cart,
          (signal) =>
            ledger.releaseVerifiedFailedAttempt({ cartId: cart, attemptId: attempt, createdClaimIds: ids }, signal),
          { timeout: 5 },
        );
      logger.info(
        `[purchase-limit] release-failed cart=${cart} attempt=${attempt} evidence=${evidence} outcome=${outcome}`,
      );
      return;
    }

    if (!order?.trim()) throw new Error('Purchase limit repair requires an existing order ID');
    const source = await readOriginalOrderFacts(order, container);
    const outcome =
      source.kind === 'eligible' && source.facts.cartId === cart && source.facts.orderId === order
        ? await container
            .resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE)
            .upsertHistoricalOrder(source.facts, { attemptId: attempt, createdClaimIds: ids })
        : 'unresolved';
    logger.info(`[purchase-limit] repair order=${order} evidence=${evidence} outcome=${outcome}`);
    return;
  }
  if (
    !['audit', 'reservations', 'backfill'].includes(mode) ||
    (mode !== 'backfill' && (apply || confirm !== undefined)) ||
    [order, cart, attempt, claims, expected, evidence].some((value) => value !== undefined) ||
    !flags.through ||
    !/^\d+$/.test(flags['batch-size'] ?? '100') ||
    utcMicros(flags.through).slice(-3) !== '000'
  ) {
    throw new Error('Expected audit, reservations or backfill with explicit UTC --through');
  }
  const page = {
    through: new Date(flags.through),
    after: flags.after === undefined ? undefined : JSON.parse(flags.after),
    batchSize: Number(flags['batch-size'] ?? 100),
  };
  const result =
    mode === 'reservations'
      ? await reportReservations(page, container)
      : mode === 'audit'
        ? await auditPurchaseLimit(page, container)
        : await backfillPurchaseLimit({ ...page, apply, confirm }, container);
  logger.info(`[purchase-limit] mode=${mode} apply=${apply} through=${flags.through} ${JSON.stringify(result)}`);
}
