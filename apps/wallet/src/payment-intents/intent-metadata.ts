import { SQL, sql } from 'drizzle-orm';
import type { OrderRejectionReason } from '@packages/event-contracts/streams';
import { paymentIntents } from '../schema';

/**
 * 결제 건(`payment_intents`)의 `metadata` 를 읽고 쓰는 유일한 곳.
 *
 * `metadata` 는 결제 건을 만드는 쪽(Medusa·membership·wallet 의 인보이스 집행)이 채우는 스키마 없는 jsonb 다.
 * 대부분은 호출자의 메모지만 몇몇 키는 wallet 의 동작을 가른다(멤버십 결제면 포인트·환불 금지, 승인 미루기,
 * 정기결제 중복 차단). 그 키 이름을 이 파일에만 둔다 — 다른 파일은 뜻으로 묻는다.
 * 키를 칼럼으로 올리거나 이름을 바꿀 때 여기만 고치면 되고, `intent-metadata.spec.ts` 가 밖에서 키로 읽는 것을 막는다.
 *
 * 결제 건이 어디서 왔는지(Medusa 주문인가)는 여기서 추측하지 않는다. Medusa 는 자기를 밝히는 키를 보내지 않는다.
 */
export type IntentMetadata = Record<string, unknown> | null | undefined;

export interface CashReceiptRequest {
  type: '소득공제' | '지출증빙';
  customerIdentityNumber: string;
}

const KEY = {
  type: 'type',
  approvalMode: 'approvalMode',
  idempotencyKey: 'idempotencyKey',
  medusaSessionId: 'medusaSessionId',
  email: 'email',
  customerEmail: 'customerEmail',
  customerName: 'customerName',
  customerMobilePhone: 'customerMobilePhone',
  orderName: 'orderName',
  cashReceipt: 'cashReceipt',
  subscriberRef: 'subscriberRef',
  subscriberType: 'subscriberType',
  purpose: 'purpose',
  orderRejection: 'orderRejection',
} as const;

const MEMBERSHIP_FEE = 'MEMBERSHIP_FEE';
const DEFERRED = 'DEFERRED';

function text(metadata: IntentMetadata, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : undefined;
}

// ─── 읽기 ─────────────────────────────────────────────────────────────────────

/** 호출자가 붙인 결제 종류 표지. 지금 쓰이는 값은 membership 의 `MEMBERSHIP_FEE` 하나다. */
export function intentType(metadata: IntentMetadata): string | undefined {
  return text(metadata, KEY.type);
}

/** 멤버십 결제인가. 포인트 사용·카드 결제·환불을 막는 정책이 이 판정을 쓴다. membership 이 밝힌 값만 믿는다. */
export function isMembershipFee(metadata: IntentMetadata): boolean {
  return metadata?.[KEY.type] === MEMBERSHIP_FEE;
}

/** 결제창이 끝나도 승인을 미루고 호출자의 확정을 기다리는 결제 건인가(Medusa 가 붙인다). */
export function isDeferredApproval(metadata: IntentMetadata): boolean {
  return metadata?.[KEY.approvalMode] === DEFERRED;
}

/** 알림을 받을 이메일. 만드는 쪽마다 키가 다르다(membership=`email`, Medusa=`customerEmail`). */
export function notifyEmail(metadata: IntentMetadata): string | undefined {
  const email = metadata?.[KEY.email] ?? metadata?.[KEY.customerEmail];
  return typeof email === 'string' && email.includes('@') ? email : undefined;
}

export function customerName(metadata: IntentMetadata): string | undefined {
  return text(metadata, KEY.customerName);
}

/** PG 결제창에 미리 채우는 구매자 이메일. 알림과 달리 `customerEmail` 만 본다 — membership 결제창은 채우지 않는다. */
export function buyerEmail(metadata: IntentMetadata): string | undefined {
  return text(metadata, KEY.customerEmail);
}

export function buyerPhone(metadata: IntentMetadata): string | undefined {
  return text(metadata, KEY.customerMobilePhone);
}

/** PG 결제창·명세에 찍히는 주문명. 없을 때의 기본값은 결제수단마다 달라 부르는 쪽이 정한다. */
export function orderName(metadata: IntentMetadata): string | undefined {
  return text(metadata, KEY.orderName);
}

/** 고객이 결제 확인 단계에서 신청한 현금영수증. 입금이 확인된 뒤 발급한다. */
export function cashReceiptRequest(metadata: IntentMetadata): CashReceiptRequest | undefined {
  const value = metadata?.[KEY.cashReceipt];
  if (typeof value !== 'object' || value === null) return undefined;
  if (!('type' in value) || !('customerIdentityNumber' in value)) return undefined;
  const { type, customerIdentityNumber } = value;
  if (type !== '소득공제' && type !== '지출증빙') return undefined;
  if (typeof customerIdentityNumber !== 'string') return undefined;
  return { type, customerIdentityNumber };
}

/**
 * 정기결제 청구 결제 건의 구독자 라우팅 값. 이벤트 payload 의 extra 로 실어 membership 이 계약을 찾게 한다.
 * 성공·실패뿐 아니라 취소·만료에도 실어야 membership 이 청구 선점을 푼다. 구독과 무관한 결제 건은 전부 undefined 다.
 */
export function subscriberRouting(metadata: IntentMetadata): Record<string, unknown> {
  return {
    subscriberRef: metadata?.[KEY.subscriberRef],
    subscriberType: metadata?.[KEY.subscriberType],
    purpose: metadata?.[KEY.purpose],
  };
}

// ─── 쓰기 (wallet 이 스스로 넣는 키) ──────────────────────────────────────────

export function withCashReceiptRequest(metadata: IntentMetadata, request: CashReceiptRequest): Record<string, unknown> {
  return { ...(metadata ?? {}), [KEY.cashReceipt]: request };
}

/** 주문을 만들 수 없어 취소한 이유. 결제 화면(wallet-web)이 고객 안내에 쓴다. */
export function withOrderRejection(metadata: IntentMetadata, reason: OrderRejectionReason): Record<string, unknown> {
  return { ...(metadata ?? {}), [KEY.orderRejection]: reason };
}

export interface BillingKeys {
  /** 같은 청구가 두 번 결제 건을 만들지 못하게 하는 키. 부분 unique 인덱스가 이 값을 본다. */
  idempotencyKey: string;
  invoiceId?: string;
  billingAgreementId?: string;
  subscriberRef?: string;
  subscriberType?: string;
}

/**
 * 정기결제 결제 건에 wallet 의 키를 찍는다.
 * 호출자가 보낸 metadata 에 같은 이름의 키가 있으면 호출자 값이 이긴다 — 옛 순서 그대로다.
 */
export function stampBillingKeys(keys: BillingKeys, callerMetadata: IntentMetadata): Record<string, unknown> {
  return { ...keys, ...(callerMetadata ?? {}) };
}

// ─── SQL 조건 ─────────────────────────────────────────────────────────────────

/** 멱등 키로 결제 건 찾기. `idx_payment_intents_billing_idempotency_key` 의 식과 글자까지 같아야 인덱스를 탄다. */
export function whereIdempotencyKey(idempotencyKey: string): SQL {
  return sql`${paymentIntents.metadata}->>'idempotencyKey' = ${idempotencyKey}`;
}

export function whereMembershipFee(): SQL {
  return sql`${paymentIntents.metadata}->>'type' = 'MEMBERSHIP_FEE'`;
}

/** Medusa 결제 세션에서 만든 결제 건. 주문 매출 통계가 이 표지로 상품 주문을 가린다. */
export function whereHasMedusaSession(): SQL {
  return sql`${paymentIntents.metadata} ? 'medusaSessionId'`;
}

// ─── 가드 ─────────────────────────────────────────────────────────────────────

const GUARDED_KEYS = Object.values(KEY)
  .filter((key) => key !== KEY.purpose)
  .join('|');

const KEY_READ_PATTERNS = [
  // 결제 건에서 곧장 키로 읽기: intent.metadata?.x, intentInfo.metadata.x
  /\bintent\w*(?:\[\d+\])?\??\.metadata\??\.[A-Za-z_]/,
  // 별칭을 거쳐 아는 키로 읽기: metadata?.type, meta.orderName, intentMeta.email
  new RegExp(`\\b(?:metadata|meta|intentMeta)\\??\\.(?:${GUARDED_KEYS})\\b`),
  // SQL 로 읽기
  /paymentIntents\.metadata\}\s*(?:->>|->|\?)/,
];

/** 소스 한 파일에서 결제 건 metadata 를 키로 직접 읽는 줄을 찾는다. 주석 줄은 건너뛴다. */
export function findIntentMetadataKeyReads(source: string): Array<{ line: number; text: string }> {
  return source.split('\n').flatMap((raw, index) => {
    const text = raw.trim();
    if (text.startsWith('//') || text.startsWith('*') || text.startsWith('/*')) return [];
    return KEY_READ_PATTERNS.some((pattern) => pattern.test(text)) ? [{ line: index + 1, text }] : [];
  });
}
