import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys } from '@medusajs/framework/utils';
import type { MasterQuantity, OrderFacts, OrderIdentity } from '../../modules/purchase-limit/service';
import {
  aggregateMasterQuantities,
  isPimProduct,
  isWithdrawnCustomer,
  readAlmondUserId,
  UnresolvedPurchaseLimitError,
} from '../../utils/purchase-limit';

type Result<T> = { kind: 'eligible'; facts: T } | { kind: 'excluded' | 'unresolved'; reason: string };
export type OrderCursor = { id: string; createdAt: string };

export async function readOrderIdentity(
  orderId: string,
  container: MedusaContainer,
  mode: 'live' | 'history' = 'live',
): Promise<Result<OrderIdentity>> {
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const { rows } = await db.raw(
    `SELECT o.status, o.is_draft_order, o.metadata->>'source' AS source, o.created_at, o.canceled_at,
            c.id AS cart_id, c.completed_at, u.metadata, u.deleted_at
       FROM "order" o
       LEFT JOIN order_cart oc ON oc.order_id = o.id AND oc.deleted_at IS NULL
       LEFT JOIN cart c ON c.id = oc.cart_id AND c.customer_id = o.customer_id AND c.deleted_at IS NULL
       LEFT JOIN customer u ON u.id = o.customer_id
      WHERE o.id = ? AND o.deleted_at IS NULL`,
    [orderId],
  );
  if (rows.length !== 1) return { kind: 'unresolved', reason: 'order or cart link missing or ambiguous' };
  const row = rows[0];
  if (row.is_draft_order || row.status === 'draft') return { kind: 'excluded', reason: 'draft' };
  // 카트 metadata가 주문으로 복사될 수 있다. 실제 카트의 선점은 이 값만으로 확정·취소를 건너뛰지 않는다.
  if (row.source?.toLowerCase() === 'cafe24') {
    if (!row.cart_id) return { kind: 'excluded', reason: 'Cafe24' };
    if (mode === 'history') return { kind: 'unresolved', reason: 'conflicting order origin' };
  }
  if (!row.cart_id || !row.completed_at) return { kind: 'unresolved', reason: 'ordinary checkout not proven' };
  if ((row.status === 'canceled') !== Boolean(row.canceled_at)) {
    return { kind: 'unresolved', reason: 'inconsistent cancellation' };
  }

  // 탈퇴 처리로 소프트 삭제된 고객도 명시적 익명화 증거가 있을 때만 연결을 비운다.
  const almondUserId = readAlmondUserId(row);
  if (!isWithdrawnCustomer(row) && (!almondUserId || row.deleted_at)) {
    return { kind: 'unresolved', reason: 'unknown customer' };
  }

  return {
    kind: 'eligible',
    facts: { orderId, cartId: row.cart_id, almondUserId, createdAt: row.created_at, canceledAt: row.canceled_at },
  };
}

export async function readOriginalOrderFacts(orderId: string, container: MedusaContainer): Promise<Result<OrderFacts>> {
  const identity = await readOrderIdentity(orderId, container, 'history');
  return identity.kind === 'eligible' ? readOriginalLines(identity.facts, container) : identity;
}

export async function readOriginalLines(
  identity: OrderIdentity,
  container: MedusaContainer,
): Promise<Result<OrderFacts>> {
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);

  // 최초 주문 버전과 완료 카트의 줄 전체가 중복 개수까지 같아야 한다.
  // 직접 수정·유실된 v1을 최신 수량으로 메우거나, 교환으로 추가된 줄을 구매로 세지 않는다.
  const { rows } = await db.raw(
    `WITH original AS (
       SELECT l.product_id, l.variant_id, l.product_handle, i.quantity
         FROM order_item i LEFT JOIN order_line_item l ON l.id = i.item_id AND l.deleted_at IS NULL
        WHERE i.order_id = ? AND i.version = 1 AND i.deleted_at IS NULL
     ), purchased AS (
       SELECT product_id, variant_id, product_handle, quantity FROM cart_line_item
        WHERE cart_id = ? AND deleted_at IS NULL
     )
     SELECT o.quantity, o.product_handle, p.id, p.metadata, v.id AS variant_id, v.metadata AS variant_metadata,
            EXISTS ((TABLE original EXCEPT ALL TABLE purchased) UNION ALL
                    (TABLE purchased EXCEPT ALL TABLE original)) AS inconsistent
       FROM original o
       LEFT JOIN product p ON p.id = o.product_id
       LEFT JOIN product_variant v ON v.id = o.variant_id AND v.product_id = p.id`,
    [identity.orderId, identity.cartId],
  );
  if (!rows.length || rows[0].inconsistent) return { kind: 'unresolved', reason: 'original line set not proven' };

  const targets: MasterQuantity[] = [];
  for (const row of rows) {
    // 소프트 삭제한 과거 상품도 당시 handle과 같은 상품·옵션의 PIM Master가 일치할 때만 복원한다.
    if (!row.id || !row.variant_id) return { kind: 'unresolved', reason: 'missing historical product or variant' };
    const masterId = row.metadata?.pimMasterId;
    if (typeof masterId !== 'string' || !masterId.trim() || masterId !== row.product_handle) {
      const projected =
        isPimProduct(row.metadata, row.variant_metadata) ||
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.product_handle);
      if (projected) return { kind: 'unresolved', reason: 'historical Master not proven' };
      continue;
    }
    targets.push({ masterId, quantity: Number(row.quantity), lifetimeLimit: null });
  }
  if (!targets.length) return { kind: 'excluded', reason: 'no PIM products' };
  try {
    const masters = aggregateMasterQuantities(targets).map(({ masterId, quantity }) => ({ masterId, quantity }));
    return { kind: 'eligible', facts: { ...identity, masters } };
  } catch (error) {
    if (error instanceof UnresolvedPurchaseLimitError) return { kind: 'unresolved', reason: 'invalid quantity' };
    throw error;
  }
}

export async function listCandidateOrderIds(
  { after, through, batchSize }: { after?: OrderCursor | null; through: Date; batchSize: number },
  container: MedusaContainer,
): Promise<{ orderIds: string[]; cursor: OrderCursor | null }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000 || !Number.isFinite(through.getTime())) {
    throw new RangeError('Invalid order scan bounds');
  }
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  // JS Date는 PostgreSQL의 마이크로초를 버리므로 커서는 문자열로 왕복한다.
  const { rows } = await db.raw(
    `SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM "order" WHERE deleted_at IS NULL AND created_at <= ?
        ${after ? 'AND (created_at, id) > (?, ?)' : ''}
      ORDER BY created_at, id LIMIT ?`,
    [through, ...(after ? [after.createdAt, after.id] : []), batchSize],
  );
  return { orderIds: rows.map((row: OrderCursor) => row.id), cursor: rows[rows.length - 1] ?? null };
}
