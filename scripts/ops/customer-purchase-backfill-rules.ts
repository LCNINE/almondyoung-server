/**
 * 고객 구매 지표 백필 규칙. analytics 가 이미 받아 둔 주문 이벤트(`fact_order_events`)를 실시간 consumer 와
 * 같은 규칙으로 `fact_customer_orders` 행으로 바꾼다 — 키는 externalOrderId ?? orderId, 금액은 최초 주문금액
 * (`totalAmount`), 시각은 `createdAt`. 결제 intent 가 실리기 전의 자사몰 주문은 커머스 결제 기록의 intent 로 채우고,
 * 살아 있는 결제가 둘 이상이면 고르지 않고 비워 둔다(세어서 보고 — 수동 대조 대상).
 * 영구 삭제된 회원의 주문은 금액만 익명으로 남긴다(실시간 consumer 의 forgetCustomer 와 같은 결과).
 */

export interface StoredOrderEvent {
  messageType: string;
  occurredAt: Date | null;
  payload: unknown;
}

export interface CustomerOrderFactRow {
  salesChannel: string;
  externalOrderId: string;
  orderId: string;
  customerId: string | null;
  walletIntentId: string | null;
  originalAmount: number;
  orderedAt: Date;
}

export interface CancellationRow {
  salesChannel: string | null;
  externalOrderId: string | null;
  orderId: string;
  cancelledAt: Date;
}

export interface CustomerOrderStats {
  events: number;
  withoutCustomer: number;
  malformed: number;
  duplicates: number;
  intentFromEvent: number;
  intentFromCommerce: number;
  intentMissing: number;
  multiIntent: number;
  customerGone: number;
}

/** 지금 계정이 있는 회원 — 없으면 영구 삭제된 회원이다. */
export interface LiveCustomers {
  has(userId: string): boolean;
}

/** 실시간 consumer 와 같은 채널 이름 — 이 채널의 주문만 커머스 결제 기록으로 intent 를 채운다. */
export const STORE_CHANNEL = 'medusa';

function field(payload: unknown, key: string): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined;
  return Object.entries(payload).find(([name]) => name === key)?.[1];
}

function text(payload: unknown, key: string): string | null {
  const value = field(payload, key);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function amount(payload: unknown, key: string): number | null {
  const value = field(payload, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function time(value: string | null): Date | null {
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function customerOrdersFromEvents(
  events: Iterable<StoredOrderEvent>,
  commerceIntentsByOrder: ReadonlyMap<string, readonly string[]>,
  liveCustomers: LiveCustomers,
): { rows: CustomerOrderFactRow[]; stats: CustomerOrderStats } {
  const stats: CustomerOrderStats = {
    events: 0,
    withoutCustomer: 0,
    malformed: 0,
    duplicates: 0,
    intentFromEvent: 0,
    intentFromCommerce: 0,
    intentMissing: 0,
    multiIntent: 0,
    customerGone: 0,
  };
  const rows: CustomerOrderFactRow[] = [];
  const seen = new Set<string>();

  for (const event of events) {
    if (event.messageType !== 'OrderCreated') continue;
    stats.events += 1;
    const { payload } = event;
    const customerId = text(payload, 'customerId');
    if (customerId === null) {
      stats.withoutCustomer += 1;
      continue;
    }
    const orderId = text(payload, 'orderId');
    const salesChannel = text(payload, 'salesChannel');
    const originalAmount = amount(payload, 'totalAmount');
    const orderedAt = time(text(payload, 'createdAt'));
    if (orderId === null || salesChannel === null || originalAmount === null || orderedAt === null) {
      stats.malformed += 1;
      continue;
    }
    const externalOrderId = text(payload, 'externalOrderId') ?? orderId;
    const key = `${salesChannel}\u0000${externalOrderId}`;
    if (seen.has(key)) {
      stats.duplicates += 1;
      continue;
    }
    seen.add(key);

    let walletIntentId = text(payload, 'walletIntentId');
    if (walletIntentId !== null) {
      stats.intentFromEvent += 1;
    } else {
      const fromCommerce = salesChannel === STORE_CHANNEL ? (commerceIntentsByOrder.get(externalOrderId) ?? []) : [];
      if (fromCommerce.length > 1) {
        stats.multiIntent += 1;
      } else if (fromCommerce.length === 1) {
        walletIntentId = fromCommerce[0];
        stats.intentFromCommerce += 1;
      } else {
        stats.intentMissing += 1;
      }
    }

    const live = liveCustomers.has(customerId);
    if (!live) stats.customerGone += 1;
    rows.push({ salesChannel, externalOrderId, orderId, customerId: live ? customerId : null, walletIntentId, originalAmount, orderedAt });
  }
  return { rows, stats };
}

export function cancellationsFromEvents(events: Iterable<StoredOrderEvent>): CancellationRow[] {
  const rows: CancellationRow[] = [];
  for (const event of events) {
    if (event.messageType !== 'OrderCancelled') continue;
    // 부분 취소는 주문을 구매에서 빼지 않는다 — 돌려준 금액은 환불로 빠진다.
    if (field(event.payload, 'cancelledLines') !== undefined) continue;
    const orderId = text(event.payload, 'orderId');
    const cancelledAt = time(text(event.payload, 'cancelledAt')) ?? event.occurredAt;
    if (orderId === null || cancelledAt === null) continue;
    rows.push({
      salesChannel: text(event.payload, 'salesChannel'),
      externalOrderId: text(event.payload, 'externalOrderId'),
      orderId,
      cancelledAt,
    });
  }
  return rows;
}
