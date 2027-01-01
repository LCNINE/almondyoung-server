import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import type { Context } from '@medusajs/framework/types';
import {
  generateEntityId,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from '@medusajs/framework/utils';
import {
  aggregateMasterQuantities,
  isWithdrawnCustomer,
  readAlmondUserId,
  readPurchaseLimitMeta,
  UnresolvedPurchaseLimitError,
} from '../../utils/purchase-limit';
import { acquireCustomerMasterLocks, acquireSubjectLock, requireTxEm, type SubjectKey } from './locks';
import PurchaseLimitClaim from './models/purchase-limit-claim';

export type ClaimStatus = 'RESERVED' | 'CONFIRMED' | 'RELEASED';

export type MasterQuantity = {
  masterId: string;
  quantity: number;
  /** 카트 사전 조회 값. 최종 승인 시 잠금 획득 후 다시 조회한다. */
  lifetimeLimit: number | null;
};

export type ConsumeBatchInput = {
  cartId: string;
  attemptId: string;
  almondUserId: string;
  masters: readonly MasterQuantity[];
  enforce: boolean;
};

export type ConsumeBatchResult = {
  outcome: 'reserved' | 'already-reserved' | 'already-ordered';
  createdClaimIds: string[];
  claimIds: string[];
};

export type OrderFacts = {
  orderId: string;
  cartId: string | null;
  almondUserId: string | null;
  masters: readonly { masterId: string; quantity: number }[];
  createdAt: Date;
  canceledAt: Date | null;
};

export type OrderIdentity = Omit<OrderFacts, 'masters'>;

export type CompensationInput = {
  cartId: string;
  attemptId: string;
  createdClaimIds: readonly string[];
};

type OrderResult = 'applied' | 'already' | 'conflict' | 'missing';
type ExpectedReservation = Omit<CompensationInput, 'cartId'>;
type OrderClaim = CartClaim & { cart_id: string | null; order_id: string | null; release_reason: string | null };

type CartClaim = {
  id: string;
  attempt_id: string | null;
  almond_user_id: string | null;
  master_id: string;
  quantity: number;
  status: ClaimStatus;
};

function denied(reason: 'UNRESOLVED' | 'CONFLICT' | 'EXCEEDED') {
  return new MedusaError(MedusaError.Types.NOT_ALLOWED, `PURCHASE_LIMIT_${reason}`);
}

// 삭제된 주문을 가리키는 링크, 완료 시각만 있는 카트 등은 자동 해제하지 않는다.
async function cartState(em: EntityManager, cartId: string, customerId?: string) {
  const rows = await em.execute<
    { customer_id: string | null; completed_at: Date | null; order_id: string | null; live_order: string | null }[]
  >(
    `SELECT c.customer_id, c.completed_at, oc.order_id, o.id AS live_order FROM cart c
     LEFT JOIN order_cart oc ON oc.cart_id = c.id AND oc.deleted_at IS NULL
     LEFT JOIN "order" o ON o.id = oc.order_id AND o.deleted_at IS NULL
     WHERE c.id = ? AND c.deleted_at IS NULL`,
    [cartId],
  );
  if (rows.length !== 1 || (customerId !== undefined && rows[0].customer_id !== customerId)) return 'unknown';
  if (rows[0].live_order) return 'ordered';
  return rows[0].completed_at || rows[0].order_id ? 'unknown' : 'open';
}

async function hasVerifiedCheckoutFailure(em: EntityManager, cartId: string, attemptId: string) {
  // FAILED에는 보상 실패도 포함된다. 같은 카트의 다른 실행까지 복구가 끝난 경우만 해제한다.
  const [evidence] = await em.execute<{ verified: boolean }[]>(
    `WITH checkout_runs AS (
       SELECT run_id, state FROM workflow_execution
       WHERE workflow_id = 'complete-cart' AND deleted_at IS NULL
         AND (transaction_id IN (?) OR starts_with(transaction_id, ?))
     ), collections AS (
       SELECT link.payment_collection_id AS id, pc.status
       FROM cart_payment_collection link
       LEFT JOIN payment_collection pc ON pc.id = link.payment_collection_id AND pc.deleted_at IS NULL
       WHERE link.cart_id = ? AND link.deleted_at IS NULL
     ), sessions AS (
       SELECT ps.status, ps.authorized_at FROM payment_session ps
       JOIN collections c ON c.id = ps.payment_collection_id WHERE ps.deleted_at IS NULL
     )
     SELECT (
       (SELECT count(*) FILTER (WHERE run_id = ?) = 1 AND bool_and(state = 'reverted') FROM checkout_runs)
       AND EXISTS (SELECT 1 FROM sessions)
       AND NOT EXISTS (SELECT 1 FROM collections WHERE (status IN ('not_paid', 'failed', 'canceled')) IS NOT TRUE)
       AND NOT EXISTS (SELECT 1 FROM sessions WHERE (status IN ('error', 'canceled')) IS NOT TRUE OR authorized_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM payment p JOIN collections c ON c.id = p.payment_collection_id)
     ) AS verified`,
    [[cartId, `recover:${cartId}`, `bank-transfer-recovery:${cartId}`], `manual-recover:${cartId}:`, cartId, attemptId],
  );

  return evidence?.verified === true;
}

async function lockCustomer(em: EntityManager, almondUserId: string) {
  // 탈퇴 갱신이 선점 커밋보다 먼저 끝나서 이전 ID가 다시 기록되지 않도록 한다.
  const users = await em.execute<{ id: string; metadata: unknown }[]>(
    `SELECT u.id, u.metadata FROM customer u
     WHERE u.deleted_at IS NULL AND u.metadata->>'almond_user_id' = ?
       AND u.metadata->>'withdrawn_at' IS NULL
     FOR SHARE OF u`,
    [almondUserId],
  );
  return users.length === 1 && readAlmondUserId(users[0]) === almondUserId ? users[0].id : null;
}

// 예약/백필 모두 고객 행 잠금을 기다린 후 별도 문장에서 주문 소유권·링크·전체 취소를 재확인한다.
async function currentOrder(em: EntityManager, { almondUserId, orderId, cartId }: OrderIdentity) {
  const customerId = almondUserId ? await lockCustomer(em, almondUserId) : null;

  if (almondUserId !== null && !customerId) return null;

  const rows = await em.execute<
    {
      cart_id: string;
      order_id: string;
      customer_id: string;
      metadata: unknown;
      source: string | null;
      created_at: Date;
      canceled_at: Date | null;
      status: string;
      is_draft_order: boolean;
    }[]
  >(
    `SELECT c.id AS cart_id, oc.order_id, o.customer_id, o.created_at, o.canceled_at, o.status,
            o.is_draft_order, o.metadata->>'source' AS source, u.metadata
     FROM order_cart oc
     LEFT JOIN "order" o ON o.id = oc.order_id AND o.deleted_at IS NULL
     LEFT JOIN cart c ON c.id = oc.cart_id AND c.customer_id = o.customer_id
       AND c.completed_at IS NOT NULL AND c.deleted_at IS NULL
     LEFT JOIN customer u ON u.id = o.customer_id
     WHERE (oc.order_id = ? OR oc.cart_id = ?) AND oc.deleted_at IS NULL`,
    [orderId, cartId],
  );
  if (rows.length !== 1) return null;

  const [order] = rows;

  if (
    order.order_id !== orderId ||
    order.cart_id !== cartId ||
    !order.customer_id ||
    order.is_draft_order ||
    order.status === 'draft' ||
    (customerId ? order.customer_id !== customerId : !isWithdrawnCustomer(order)) ||
    (order.status === 'canceled') !== Boolean(order.canceled_at)
  ) {
    return null;
  }

  return order;
}

function matchesHistory(claims: OrderClaim[], masters: OrderFacts['masters']) {
  const quantities = new Map(masters.map(({ masterId, quantity }) => [masterId, quantity]));

  if (
    !masters.length ||
    quantities.size !== masters.length ||
    masters.some(
      ({ masterId, quantity }) =>
        !masterId?.trim() || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647,
    )
  ) {
    return false;
  }

  return (
    !claims.length ||
    (claims.length === quantities.size &&
      claims.every(({ master_id, quantity }) => quantities.get(master_id) === quantity))
  );
}

async function readCurrentLimits(em: EntityManager, masterIds: string[]) {
  const rows = await em.execute<{ metadata: unknown }[]>(
    `SELECT metadata FROM product WHERE deleted_at IS NULL AND status = 'published'
       AND metadata->>'pimMasterId' IN (?)`,
    [masterIds],
  );
  const limits = new Map<string, number | null>();
  for (const row of rows) {
    const { masterId, lifetimeLimit } = readPurchaseLimitMeta(row.metadata);
    if (limits.has(masterId)) throw denied('UNRESOLVED');
    limits.set(masterId, lifetimeLimit);
  }
  if (masterIds.some((id) => !limits.has(id))) throw denied('UNRESOLVED');
  return limits;
}

export function purchasedQuantity(value: string): number {
  const quantity = Number(value);

  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new RangeError('Invalid purchase limit SUM');

  return quantity;
}

// READ COMMITTED에서 대기 중 커밋된 선점도 보이도록 잠금과 별도의 SQL로 조회한다.
export async function sumByMaster(
  em: EntityManager,
  almondUserId: string,
  masterIds: readonly string[],
): Promise<Map<string, number>> {
  requireTxEm({ transactionManager: em });

  const totals = new Map(masterIds.map((id) => [id, 0]));

  if (!totals.size) return totals;

  const rows = await em.execute<{ master_id: string; purchased_quantity: string }[]>(
    `SELECT master_id, SUM(quantity)::text AS purchased_quantity
     FROM purchase_limit_claim
     WHERE almond_user_id = ?
       AND master_id IN (?)
       AND status IN ('RESERVED', 'CONFIRMED')
       AND deleted_at IS NULL
     GROUP BY master_id`,
    [almondUserId, [...totals.keys()]],
  );

  for (const row of rows) {
    totals.set(row.master_id, purchasedQuantity(row.purchased_quantity));
  }

  return totals;
}

export default class PurchaseLimitModuleService extends MedusaService({ PurchaseLimitClaim }) {
  async consumeBatch(input: ConsumeBatchInput): Promise<ConsumeBatchResult> {
    try {
      const masters = aggregateMasterQuantities(input.masters);
      if (!input.attemptId?.trim() || !masters.length || masters.some(({ masterId }) => !masterId?.trim())) {
        throw denied('UNRESOLVED');
      }
      return await this.consumeBatch_({ ...input, masters });
    } catch (error) {
      if (error instanceof UnresolvedPurchaseLimitError) throw denied('UNRESOLVED');
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw denied('CONFLICT');
      throw error;
    }
  }

  @InjectTransactionManager()
  private async consumeBatch_(
    { cartId, attemptId, almondUserId, masters, enforce }: ConsumeBatchInput,
    @MedusaContext() sharedContext?: Context<EntityManager>,
  ): Promise<ConsumeBatchResult> {
    const em = requireTxEm(sharedContext);
    await acquireSubjectLock(em, { cartId });
    const state = await cartState(em, cartId);
    if (state === 'ordered') return { outcome: 'already-ordered', claimIds: [], createdClaimIds: [] };
    if (state !== 'open') throw denied('UNRESOLVED');

    const existing = await em.execute<CartClaim[]>(
      `SELECT id, attempt_id, almond_user_id, master_id, quantity, status FROM purchase_limit_claim
       WHERE cart_id = ? AND deleted_at IS NULL
         AND (status <> 'RELEASED' OR attempt_id = ? OR order_id IS NOT NULL)`,
      [cartId, attemptId],
    );
    if (existing.length) {
      const requested = new Map(masters.map(({ masterId, quantity }) => [masterId, quantity]));
      if (
        existing.length !== requested.size ||
        existing.some(
          (claim) =>
            claim.status !== 'RESERVED' ||
            claim.attempt_id !== attemptId ||
            claim.almond_user_id !== almondUserId ||
            requested.get(claim.master_id) !== claim.quantity,
        )
      ) {
        throw denied('CONFLICT');
      }
    }

    const ids = masters.map(({ masterId }) => masterId);
    await acquireCustomerMasterLocks(
      em,
      ids.map((masterId) => ({ almondUserId, masterId })),
    );
    const customerId = await lockCustomer(em, almondUserId);
    if (!customerId) throw denied('UNRESOLVED');
    // FOR SHARE를 기다리는 동안 바뀐 카트 소유자와 주문 상태를 새 스냅샷에서 확인한다.
    const current = await cartState(em, cartId, customerId);
    if (current === 'ordered') return { outcome: 'already-ordered', claimIds: [], createdClaimIds: [] };
    if (current !== 'open') throw denied('UNRESOLVED');
    if (existing.length) {
      return { outcome: 'already-reserved', claimIds: existing.map(({ id }) => id), createdClaimIds: [] };
    }
    if (enforce) {
      const limits = await readCurrentLimits(em, ids);
      const used = await sumByMaster(em, almondUserId, ids);
      for (const { masterId, quantity } of masters) {
        const limit = limits.get(masterId);
        if (limit != null && (used.get(masterId) ?? 0) > limit - quantity) throw denied('EXCEEDED');
      }
    }

    const rows = masters.map(({ masterId, quantity }) => ({
      id: generateEntityId(undefined, 'plc'),
      master_id: masterId,
      quantity,
    }));
    await em.execute(
      `INSERT INTO purchase_limit_claim (id, almond_user_id, master_id, cart_id, attempt_id, quantity, status)
       SELECT id, ?, master_id, ?, ?, quantity, 'RESERVED'
       FROM jsonb_to_recordset(?::jsonb) AS item(id text, master_id text, quantity integer)`,
      [almondUserId, cartId, attemptId, JSON.stringify(rows)],
    );
    const claimIds = rows.map(({ id }) => id);
    return { outcome: 'reserved', claimIds, createdClaimIds: [...claimIds] };
  }

  // 호출자는 실패가 입증된 해당 실행의 보상 데이터만 넘긴다. 시간 경과만으로 해제하지 않는다.
  async releaseFailedAttempt(input: CompensationInput): Promise<void> {
    if (input.createdClaimIds.length) await this.releaseFailedAttempt_(input, 'order_creation_failed');
  }

  // 운영 CLI는 Medusa 체크아웃의 카트 잠금을 잡고 승인 정보를 확인한 뒤 이 메서드를 호출한다.
  async releaseVerifiedFailedAttempt(input: CompensationInput, signal?: AbortSignal): Promise<'applied' | 'conflict'> {
    return this.releaseFailedAttempt_(input, 'operator_verified_failure', signal);
  }

  @InjectTransactionManager()
  private async releaseFailedAttempt_(
    { cartId, attemptId, createdClaimIds }: CompensationInput,
    reason: 'order_creation_failed' | 'operator_verified_failure',
    signal?: AbortSignal,
    @MedusaContext() sharedContext?: Context<EntityManager>,
  ): Promise<'applied' | 'conflict'> {
    const em = requireTxEm(sharedContext);
    await acquireSubjectLock(em, { cartId });
    const claims = await em.execute<Pick<CartClaim, 'id' | 'almond_user_id' | 'master_id'>[]>(
      `SELECT id, almond_user_id, master_id FROM purchase_limit_claim
       WHERE cart_id = ? AND attempt_id = ? AND status = 'RESERVED' AND deleted_at IS NULL`,
      [cartId, attemptId],
    );
    const owned = new Set(createdClaimIds);
    if (
      !owned.size ||
      owned.size !== createdClaimIds.length ||
      claims.length !== owned.size ||
      claims.some(({ id }) => !owned.has(id))
    ) {
      return 'conflict';
    }
    await acquireCustomerMasterLocks(
      em,
      claims.flatMap(({ almond_user_id, master_id }) =>
        almond_user_id ? [{ almondUserId: almond_user_id, masterId: master_id }] : [],
      ),
    );
    if ((await cartState(em, cartId)) !== 'open') return 'conflict';
    if (reason === 'operator_verified_failure' && !(await hasVerifiedCheckoutFailure(em, cartId, attemptId))) {
      return 'conflict';
    }

    signal?.throwIfAborted();
    await em.execute(
      `UPDATE purchase_limit_claim SET status = 'RELEASED', released_at = now(),
       release_reason = ?, updated_at = now()
       WHERE cart_id = ? AND attempt_id = ? AND id IN (?) AND status = 'RESERVED' AND deleted_at IS NULL`,
      [reason, cartId, attemptId, [...owned]],
    );
    signal?.throwIfAborted();

    return 'applied';
  }

  async confirmOrder(facts: OrderIdentity | OrderFacts): Promise<OrderResult> {
    return this.applyOrder_(facts, 'confirm');
  }

  async releaseOrder(facts: OrderIdentity | OrderFacts): Promise<OrderResult> {
    return this.applyOrder_(facts, 'release');
  }

  async upsertHistoricalOrder(
    facts: OrderFacts,
    expected?: ExpectedReservation,
  ): Promise<Exclude<OrderResult, 'missing'>> {
    const result = await this.applyOrder_(facts, { masters: facts.masters, expected });

    return result === 'missing' ? 'conflict' : result;
  }

  @InjectTransactionManager()
  private async applyOrder_(
    facts: OrderIdentity | OrderFacts,
    action: 'confirm' | 'release' | { masters: OrderFacts['masters']; expected?: ExpectedReservation },
    @MedusaContext() sharedContext?: Context<EntityManager>,
  ): Promise<OrderResult> {
    const em = requireTxEm(sharedContext);
    const { cartId, orderId, almondUserId } = facts;

    // 일반 카트 주문만 지원한다. 링크 미확인 주문을 독립 주문으로 간주하면 잠금 키가 갈린다.
    if (!cartId || !orderId) return 'conflict';

    await acquireSubjectLock(em, { cartId });
    const rows = await em.execute<OrderClaim[]>(
      `SELECT id, cart_id, order_id, attempt_id, almond_user_id, master_id, quantity, status, release_reason
       FROM purchase_limit_claim WHERE (cart_id = ? OR order_id = ?) AND deleted_at IS NULL`,
      [cartId, orderId],
    );
    // 실패 후 재시도한 카트에는 종료된 시도가 남는다. 그 행만 있다면 뒤늦은 주문을 자동 복구하지 않는다.
    const claims = rows.filter((row) => row.status !== 'RELEASED' || row.order_id !== null);
    const first = claims[0];

    if (
      (!first && rows.length) ||
      claims.some(
        (row) =>
          row.cart_id !== cartId ||
          row.almond_user_id !== almondUserId ||
          row.status !== first.status ||
          row.attempt_id !== first.attempt_id ||
          (row.status !== 'RESERVED' && row.order_id !== orderId) ||
          (row.status === 'RELEASED' && row.release_reason !== 'order_canceled'),
      )
    ) {
      return 'conflict';
    }

    const history = typeof action === 'object' ? action : null;
    const expected = history?.expected;

    // 집행 OFF에서 과거 실행의 선점만 남아 있을 수 있다. 최초 주문 수량과 다른 배치는 자동 연결하지 않는다.
    if (!history && first?.status === 'RESERVED' && (!('masters' in facts) || !matchesHistory(claims, facts.masters))) {
      return 'conflict';
    }

    if (history && !matchesHistory(claims, history.masters)) return 'conflict';
    if (
      expected &&
      (first?.status !== 'RESERVED' ||
        first.attempt_id !== expected.attemptId ||
        claims.length !== expected.createdClaimIds.length ||
        claims.some(({ id }) => !expected.createdClaimIds.includes(id)))
    ) {
      return 'conflict';
    }

    const ids = first ? claims.map((row) => row.master_id) : (history?.masters.map((row) => row.masterId) ?? []);

    if (almondUserId) {
      await acquireCustomerMasterLocks(
        em,
        ids.map((masterId) => ({ almondUserId, masterId })),
      );
    }

    const order = await currentOrder(em, facts);

    if (!order || (action === 'release' && !order.canceled_at)) return 'conflict';
    // 카트에서 복사될 수 있는 출처 값만으로 실제 선점의 확정·취소를 막지 않는다.
    if (history && order.source?.toLowerCase() === 'cafe24') return 'conflict';

    const { created_at, canceled_at } = order;
    const status = canceled_at ? 'RELEASED' : 'CONFIRMED';
    const reason = canceled_at ? 'order_canceled' : null;

    if (!first) {
      if (!history) return 'missing';

      const items = history.masters.map(({ masterId, quantity }) => ({
        id: generateEntityId(undefined, 'plc'),
        master_id: masterId,
        quantity,
      }));

      await em.execute(
        `INSERT INTO purchase_limit_claim
           (id, almond_user_id, master_id, cart_id, order_id, quantity, status, confirmed_at, released_at, release_reason)
         SELECT id, ?, master_id, ?, ?, quantity, ?, ?, ?, ?
         FROM jsonb_to_recordset(?::jsonb) AS item(id text, master_id text, quantity integer)`,
        [almondUserId, cartId, orderId, status, created_at, canceled_at, reason, JSON.stringify(items)],
      );
      return 'applied';
    }

    if (first.status === status) return 'already';
    if (first.status === 'RELEASED') return 'conflict';

    await em.execute(
      `UPDATE purchase_limit_claim SET order_id = ?, status = ?, confirmed_at = COALESCE(confirmed_at, ?),
         released_at = ?, release_reason = ?, updated_at = now() WHERE id IN (?)`,
      [orderId, status, created_at, canceled_at, reason, claims.map(({ id }) => id)],
    );

    return 'applied';
  }

  // 탈퇴 워크플로가 성공한 뒤에만 호출한다. 이미 익명화된 고객의 재시도도 원래 ID로 끝까지 정리한다.
  async unlinkUser(almondUserId: string): Promise<number> {
    if (!almondUserId?.trim()) throw denied('CONFLICT');

    const subjects = await this.withdrawnSubjects_(almondUserId);
    let count = 0;

    for (const { cart_id, order_id } of subjects) {
      count += await this.unlinkSubject_(almondUserId, cart_id ? { cartId: cart_id } : { orderId: order_id });
    }

    return count;
  }

  @InjectTransactionManager()
  private async withdrawnSubjects_(almondUserId: string, @MedusaContext() sharedContext?: Context<EntityManager>) {
    const em = requireTxEm(sharedContext);
    const active = await em.execute(
      `SELECT id FROM customer WHERE deleted_at IS NULL AND metadata->>'almond_user_id' = ? LIMIT 1`,
      [almondUserId],
    );

    if (active.length) throw denied('CONFLICT');

    return em.execute<{ cart_id: string | null; order_id: string }[]>(
      `SELECT DISTINCT cart_id, CASE WHEN cart_id IS NULL THEN order_id END AS order_id
       FROM purchase_limit_claim WHERE almond_user_id = ?`,
      [almondUserId],
    );
  }

  @InjectTransactionManager()
  private async unlinkSubject_(
    almondUserId: string,
    subject: SubjectKey,
    @MedusaContext() sharedContext?: Context<EntityManager>,
  ): Promise<number> {
    const em = requireTxEm(sharedContext);
    await acquireSubjectLock(em, subject);

    const byCart = 'cartId' in subject;
    const claims = await em.execute<{ id: string; master_id: string }[]>(
      `SELECT id, master_id FROM purchase_limit_claim WHERE almond_user_id = ?
       AND ${byCart ? 'cart_id = ?' : 'cart_id IS NULL AND order_id = ?'}`,
      [almondUserId, byCart ? subject.cartId : subject.orderId],
    );

    if (!claims.length) return 0;

    await acquireCustomerMasterLocks(
      em,
      claims.map(({ master_id }) => ({ almondUserId, masterId: master_id })),
    );
    await em.execute(
      'UPDATE purchase_limit_claim SET almond_user_id = NULL, updated_at = now() WHERE almond_user_id = ? AND id IN (?)',
      [almondUserId, claims.map(({ id }) => id)],
    );

    return claims.length;
  }

  async hasReservedClaimsForCart(cartId: string): Promise<boolean> {
    const claims = await this.listPurchaseLimitClaims(
      { cart_id: cartId, status: 'RESERVED' },
      { select: ['id'], take: 1 },
    );

    return claims.length > 0;
  }

  @InjectTransactionManager()
  async getPurchasedQuantities(
    almondUserId: string,
    masterIds: readonly string[],
    @MedusaContext() sharedContext?: Context<EntityManager>,
  ): Promise<Map<string, number>> {
    return sumByMaster(requireTxEm(sharedContext), almondUserId, masterIds);
  }
}
