/**
 * 고객 구매 지표의 원천 표 두 개(`fact_customer_orders`·`fact_wallet_refunds`)를 이미 있는 기록으로 채운다.
 *
 *   주문     analytics `fact_order_events` 의 OrderCreated → 실시간 consumer 와 같은 규칙(customer-purchase-backfill-rules.ts)
 *            결제 intent 가 실리기 전의 자사몰 주문은 커머스 DB 결제 기록의 intent 로 채운다(읽기 전용, 1,000건씩 묶어 조회)
 *   취소     analytics `fact_order_events` 의 OrderCancelled → cancelled_at
 *   환불     wallet `refunds` 중 SUCCEEDED → 환불 행(회원은 그 결제 intent 의 회원)
 *   회원     user-service `users` 의 id — 없는(영구 삭제된) 회원과의 연결은 넣지 않는다. 금액은 익명으로 남는다
 *
 * 쓰기는 analytics 에만, 항상 `ON CONFLICT DO NOTHING`·`cancelled_at IS NULL` 조건이라 다시 돌려도 안전하다.
 * wallet·커머스 DB 는 읽기 전용 트랜잭션으로만 붙는다.
 *
 * 접속: `ANALYTICS_DATABASE_URL`·`WALLET_DATABASE_URL`·`MEDUSA_DATABASE_URL` 이 있으면 그것을 쓰고,
 * 없으면 `sst shell` 의 `Resource.Db` 로 같은 이름의 DB(analytics·wallet·medusa)에 붙는다.
 * `MEDUSA_DATABASE_URL` 도 `Resource.Db` 도 없으면 intent 채우기를 건너뛰고 그 수를 보고한다.
 * user-service 는 다른 배포라 `USER_SERVICE_DATABASE_URL` 로만 붙는다 — 없으면 `--apply` 를 거절한다(조회만은 경고 후 계속).
 *
 * 사용법:
 *   npx tsx scripts/ops/backfill-customer-purchase-facts.ts            # 조회만 (기본) — 무엇이 들어갈지 센다
 *   npx tsx scripts/ops/backfill-customer-purchase-facts.ts --apply    # analytics 에 쓴다
 * 배포 환경에서는 deployments/lcnine/services 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/…`.
 */
import postgres from 'postgres';
import {
  cancellationsFromEvents,
  customerOrdersFromEvents,
  STORE_CHANNEL,
  type LiveCustomers,
  type StoredOrderEvent,
} from './customer-purchase-backfill-rules';

const APPLY = process.argv.includes('--apply');
const CHUNK = 1000;

type Sql = postgres.Sql;

async function connect(database: 'analytics' | 'wallet' | 'medusa', required: boolean): Promise<Sql | null> {
  const url = process.env[`${database.toUpperCase()}_DATABASE_URL`];
  if (url) return postgres(url, { max: 1, connect_timeout: 20 });
  try {
    const { Resource } = await import('sst');
    const db: unknown = Reflect.get(Resource, 'Db');
    const conn = (key: string) => (typeof db === 'object' && db !== null ? Reflect.get(db, key) : undefined);
    const host = conn('host');
    const port = conn('port');
    const username = conn('username');
    const password = conn('password');
    if (typeof host === 'string' && typeof username === 'string' && typeof password === 'string') {
      return postgres({ host, port: Number(port), username, password, database, ssl: 'require', max: 1, connect_timeout: 20 });
    }
  } catch {
    // sst shell 밖 — 아래에서 판단한다.
  }
  if (required) throw new Error(`${database} 접속 정보가 없다 — ${database.toUpperCase()}_DATABASE_URL 이나 sst shell 로 실행할 것`);
  return null;
}

/** 영구 삭제를 가려낼 수 없을 때(조회만) — 모두 살아 있다고 보고 그렇게 알린다. */
const ASSUME_ALL_LIVE: LiveCustomers = { has: () => true };

async function loadLiveCustomers(): Promise<LiveCustomers | null> {
  const url = process.env.USER_SERVICE_DATABASE_URL;
  if (!url) return null;
  const userService = postgres(url, { max: 1, connect_timeout: 20 });
  try {
    await userService`SET default_transaction_read_only = on`;
    const rows = await userService<{ id: string }[]>`SELECT id::text FROM users`;
    return new Set(rows.map((row) => row.id));
  } finally {
    await userService.end();
  }
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

async function loadEvents(analytics: Sql): Promise<StoredOrderEvent[]> {
  const rows = await analytics<{ message_type: string; occurred_at: Date | null; payload: unknown }[]>`
    SELECT message_type, occurred_at, payload FROM fact_order_events
    WHERE message_type IN ('OrderCreated', 'OrderCancelled')
    ORDER BY created_at, message_id`;
  return rows.map((row) => ({ messageType: row.message_type, occurredAt: row.occurred_at, payload: row.payload }));
}

/** 이벤트에 intent 가 없는 자사몰 주문 id 목록 — 커머스 결제 기록에서 찾을 대상. */
function storeOrdersWithoutIntent(events: readonly StoredOrderEvent[]): string[] {
  const { rows } = customerOrdersFromEvents(events, new Map(), ASSUME_ALL_LIVE);
  return [...new Set(rows.filter((r) => r.salesChannel === STORE_CHANNEL && r.walletIntentId === null).map((r) => r.externalOrderId))];
}

async function loadCommerceIntents(medusa: Sql, orderIds: readonly string[]): Promise<Map<string, string[]>> {
  const byOrder = new Map<string, string[]>();
  await medusa`SET default_transaction_read_only = on`;
  for (const ids of chunks(orderIds)) {
    const rows = await medusa<{ order_id: string; intent_id: string }[]>`
      SELECT opc.order_id, p.data->>'intentId' AS intent_id
      FROM order_payment_collection opc
      JOIN payment p ON p.payment_collection_id = opc.payment_collection_id AND p.deleted_at IS NULL
      WHERE opc.deleted_at IS NULL AND opc.order_id = ANY(${ids}) AND p.data->>'intentId' IS NOT NULL
        AND p.canceled_at IS NULL
      ORDER BY opc.order_id, p.created_at`;
    for (const row of rows) {
      const list = byOrder.get(row.order_id) ?? [];
      if (!list.includes(row.intent_id)) list.push(row.intent_id);
      byOrder.set(row.order_id, list);
    }
  }
  return byOrder;
}

async function loadRefunds(wallet: Sql, liveCustomers: LiveCustomers) {
  await wallet`SET default_transaction_read_only = on`;
  const rows = await wallet<{ id: string; intent_id: string; amount: number; updated_at: Date; user_id: string | null }[]>`
    SELECT r.id::text, r.intent_id::text, r.amount, r.updated_at, pi.user_id
    FROM refunds r JOIN payment_intents pi ON pi.id = r.intent_id
    WHERE r.status = 'SUCCEEDED'`;
  return rows.map((row) => ({
    refundId: row.id,
    intentId: row.intent_id,
    userId: row.user_id && liveCustomers.has(row.user_id) ? row.user_id : null,
    amount: Number(row.amount),
    occurredAt: row.updated_at,
  }));
}

async function main(): Promise<void> {
  const analytics = await connect('analytics', true);
  const wallet = await connect('wallet', true);
  const medusa = await connect('medusa', false);
  if (!analytics || !wallet) throw new Error('unreachable');

  try {
    const live = await loadLiveCustomers();
    if (!live) {
      if (APPLY) throw new Error('USER_SERVICE_DATABASE_URL 이 없다 — 영구 삭제된 회원을 가려낼 수 없어 쓰지 않는다');
      console.warn('USER_SERVICE_DATABASE_URL 이 없어 영구 삭제 회원을 가려내지 않았다(customerGone 은 0 으로 보인다)');
    }
    const liveCustomers = live ?? ASSUME_ALL_LIVE;
    if (!APPLY) await analytics`SET default_transaction_read_only = on`;
    const events = await loadEvents(analytics);
    const missing = storeOrdersWithoutIntent(events);
    const commerceIntents = medusa ? await loadCommerceIntents(medusa, missing) : new Map<string, string[]>();
    if (!medusa) console.warn(`커머스 DB 접속 정보가 없어 intent 를 채우지 않는다 — 대상 ${missing.length}건`);

    const { rows: orders, stats } = customerOrdersFromEvents(events, commerceIntents, liveCustomers);
    const cancellations = cancellationsFromEvents(events);
    const refunds = await loadRefunds(wallet, liveCustomers);

    const [existing] = await analytics<{ orders: number; refunds: number }[]>`
      SELECT (SELECT count(*)::int FROM fact_customer_orders) AS orders, (SELECT count(*)::int FROM fact_wallet_refunds) AS refunds`;
    console.log(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', stats, orders: orders.length, cancellations: cancellations.length, refunds: refunds.length, existing }, null, 2));
    if (!APPLY) return;

    const result = await analytics.begin(async (txRaw) => {
      // postgres.js 의 트랜잭션 타입은 태그드 템플릿 호출 시그니처를 잃는다 — 기존 ops 스크립트와 같은 캐스팅
      // (scripts/ops/short-close-overdue-po-lines.ts). 런타임 표현은 같다.
      const tx = txRaw as unknown as Sql;
      let insertedOrders = 0;
      for (const part of chunks(orders)) {
        const values = part.map((o) => ({
          sales_channel: o.salesChannel,
          external_order_id: o.externalOrderId,
          order_id: o.orderId,
          customer_id: o.customerId,
          wallet_intent_id: o.walletIntentId,
          original_amount: o.originalAmount,
          ordered_at: o.orderedAt,
        }));
        const inserted = await tx`INSERT INTO fact_customer_orders ${tx(values)} ON CONFLICT DO NOTHING RETURNING 1`;
        insertedOrders += inserted.length;
      }
      let cancelled = 0;
      for (const c of cancellations) {
        // 실시간 consumer(markCancelled)와 같은 찾기 — 채널·주문번호가 함께 있으면 그 키로만, 아니면 주문 id 로만.
        const updated =
          c.salesChannel && c.externalOrderId
            ? await tx`UPDATE fact_customer_orders SET cancelled_at = ${c.cancelledAt}
                WHERE cancelled_at IS NULL AND sales_channel = ${c.salesChannel} AND external_order_id = ${c.externalOrderId} RETURNING 1`
            : await tx`UPDATE fact_customer_orders SET cancelled_at = ${c.cancelledAt}
                WHERE cancelled_at IS NULL AND order_id = ${c.orderId} RETURNING 1`;
        cancelled += updated.length;
      }
      let insertedRefunds = 0;
      for (const part of chunks(refunds)) {
        const values = part.map((r) => ({
          refund_id: r.refundId,
          intent_id: r.intentId,
          user_id: r.userId,
          amount: r.amount,
          occurred_at: r.occurredAt,
        }));
        const inserted = await tx`INSERT INTO fact_wallet_refunds ${tx(values)} ON CONFLICT DO NOTHING RETURNING 1`;
        insertedRefunds += inserted.length;
      }
      return { insertedOrders, cancelled, insertedRefunds };
    });
    console.log(JSON.stringify({ applied: result }, null, 2));
  } finally {
    await Promise.all([analytics.end(), wallet.end(), medusa?.end()]);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
