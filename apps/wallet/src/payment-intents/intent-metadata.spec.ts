import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  cashReceiptRequest,
  customerName,
  findIntentMetadataKeyReads,
  intentType,
  isDeferredApproval,
  isMembershipFee,
  notifyEmail,
  orderName,
  stampBillingKeys,
  subscriberRouting,
  withCashReceiptRequest,
} from './intent-metadata';

describe('결제 건 metadata 읽기', () => {
  it('멤버십 결제는 호출자가 밝힌 type 으로만 판정한다', () => {
    expect(isMembershipFee({ type: 'MEMBERSHIP_FEE' })).toBe(true);
    expect(isMembershipFee({ type: 'OTHER' })).toBe(false);
    expect(isMembershipFee({})).toBe(false);
    expect(isMembershipFee(null)).toBe(false);
    expect(isMembershipFee(undefined)).toBe(false);
  });

  it('type 은 문자열일 때만 돌려준다', () => {
    expect(intentType({ type: 'MEMBERSHIP_FEE' })).toBe('MEMBERSHIP_FEE');
    expect(intentType({ type: 3 })).toBeUndefined();
    expect(intentType(null)).toBeUndefined();
  });

  it('승인 미루기는 approvalMode 가 DEFERRED 일 때만이다', () => {
    expect(isDeferredApproval({ approvalMode: 'DEFERRED' })).toBe(true);
    expect(isDeferredApproval({ approvalMode: 'IMMEDIATE' })).toBe(false);
    expect(isDeferredApproval({})).toBe(false);
    expect(isDeferredApproval(null)).toBe(false);
  });

  it('알림 이메일은 email 을 먼저, 없으면 customerEmail 을 본다', () => {
    expect(notifyEmail({ email: 'a@example.com' })).toBe('a@example.com');
    expect(notifyEmail({ customerEmail: 'b@example.com' })).toBe('b@example.com');
    expect(notifyEmail({ email: 'a@example.com', customerEmail: 'b@example.com' })).toBe('a@example.com');
  });

  it('@ 가 없거나 문자열이 아닌 이메일은 없는 것으로 본다', () => {
    expect(notifyEmail({ email: 'not-an-email' })).toBeUndefined();
    expect(notifyEmail({ customerEmail: 42 })).toBeUndefined();
    expect(notifyEmail({})).toBeUndefined();
    expect(notifyEmail(undefined)).toBeUndefined();
  });

  it('email 이 형식에 안 맞으면 customerEmail 로 넘어가지 않는다 (옛 동작 그대로)', () => {
    expect(notifyEmail({ email: 'broken', customerEmail: 'b@example.com' })).toBeUndefined();
  });

  it('표시 이름은 문자열일 때만 돌려준다', () => {
    expect(customerName({ customerName: '홍길동' })).toBe('홍길동');
    expect(customerName({ customerName: 7 })).toBeUndefined();
    expect(orderName({ orderName: '샴푸 외 1건' })).toBe('샴푸 외 1건');
    expect(orderName({})).toBeUndefined();
    expect(orderName(null)).toBeUndefined();
  });

  it('현금영수증 요청은 모양이 맞을 때만 돌려준다', () => {
    const request = { type: '소득공제', customerIdentityNumber: '0100000000' };
    expect(cashReceiptRequest({ cashReceipt: request })).toEqual(request);
    expect(cashReceiptRequest({ cashReceipt: { type: '지출증빙', customerIdentityNumber: '1' } })).toEqual({
      type: '지출증빙',
      customerIdentityNumber: '1',
    });
    expect(cashReceiptRequest({ cashReceipt: { type: '기타', customerIdentityNumber: '1' } })).toBeUndefined();
    expect(cashReceiptRequest({ cashReceipt: { type: '소득공제' } })).toBeUndefined();
    expect(cashReceiptRequest({ cashReceipt: 'x' })).toBeUndefined();
    expect(cashReceiptRequest({})).toBeUndefined();
  });

  it('구독자 라우팅 값은 있는 그대로 뽑는다', () => {
    expect(subscriberRouting({ subscriberRef: 's1', subscriberType: 'MEMBERSHIP', purpose: 'SUBSCRIPTION' })).toEqual({
      subscriberRef: 's1',
      subscriberType: 'MEMBERSHIP',
      purpose: 'SUBSCRIPTION',
    });
    expect(subscriberRouting(null)).toEqual({
      subscriberRef: undefined,
      subscriberType: undefined,
      purpose: undefined,
    });
  });
});

describe('결제 건 metadata 쓰기', () => {
  it('현금영수증 요청을 덧붙이고 나머지 키는 그대로 둔다', () => {
    const request = { type: '소득공제' as const, customerIdentityNumber: '0100000000' };
    expect(withCashReceiptRequest({ orderName: 'x' }, request)).toEqual({ orderName: 'x', cashReceipt: request });
    expect(withCashReceiptRequest(null, request)).toEqual({ cashReceipt: request });
  });

  it('정기결제 키를 찍되 호출자가 보낸 같은 이름의 키가 이긴다 (옛 순서 그대로)', () => {
    expect(stampBillingKeys({ idempotencyKey: 'k1', invoiceId: 'inv1' }, undefined)).toEqual({
      idempotencyKey: 'k1',
      invoiceId: 'inv1',
    });
    expect(stampBillingKeys({ idempotencyKey: 'k1' }, { orderName: '정기결제', idempotencyKey: 'caller' })).toEqual({
      idempotencyKey: 'caller',
      orderName: '정기결제',
    });
  });
});

describe('findIntentMetadataKeyReads (픽스처)', () => {
  it('결제 건 metadata 의 키를 직접 읽으면 위반이다', () => {
    expect(findIntentMetadataKeyReads(`if (intent.metadata?.type === 'X') {}`)).toHaveLength(1);
    expect(findIntentMetadataKeyReads(`const a = intent.metadata.anything;`)).toHaveLength(1);
    expect(findIntentMetadataKeyReads(`const e = meta.customerEmail;`)).toHaveLength(1);
    expect(findIntentMetadataKeyReads(`const n = (params.metadata?.orderName as string) ?? 'x';`)).toHaveLength(1);
  });

  it('SQL 로 결제 건 metadata 의 키를 읽어도 위반이다', () => {
    expect(findIntentMetadataKeyReads("sql`${paymentIntents.metadata}->>'type' = 1`")).toHaveLength(1);
    expect(findIntentMetadataKeyReads("sql`${paymentIntents.metadata} ? 'medusaSessionId'`")).toHaveLength(1);
  });

  it('통째로 넘기거나 다른 테이블의 metadata 를 읽는 것은 허용한다', () => {
    expect(findIntentMetadataKeyReads(`extra: { metadata: intent.metadata ?? null },`)).toEqual([]);
    expect(findIntentMetadataKeyReads(`const m = { ...(intent.metadata ?? {}) };`)).toEqual([]);
    expect(findIntentMetadataKeyReads(`if (invoice.metadata.voidRequested) {}`)).toEqual([]);
    expect(findIntentMetadataKeyReads(`meta.tossCheckoutMode !== 'LEGACY'`)).toEqual([]);
    expect(findIntentMetadataKeyReads(`// intent.metadata?.type 은 여기서 읽지 않는다`)).toEqual([]);
  });
});

/**
 * 결제 건 metadata 의 키 이름은 `intent-metadata.ts` 한 파일에만 있어야 한다.
 * 다른 파일이 키로 직접 읽기 시작하면, 그 키를 칼럼으로 올리거나 이름을 바꿀 때 놓친다.
 */
describe('wallet 소스 전체', () => {
  const srcRoot = join(__dirname, '..');
  // 결제 건이 아닌 다른 테이블의 metadata 를 같은 키 이름으로 읽는 파일.
  const otherTables = new Set(['checkout/checkout-session.service.ts']);
  const self = 'payment-intents/intent-metadata.ts';

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
    });

  it('모듈 밖에서 결제 건 metadata 의 키를 직접 읽지 않는다', () => {
    const violations = walk(srcRoot).flatMap((full) => {
      const path = relative(srcRoot, full);
      if (path === self || path === 'schema.ts' || otherTables.has(path)) return [];
      return findIntentMetadataKeyReads(readFileSync(full, 'utf8')).map((v) => `${path}:${v.line}  ${v.text}`);
    });
    expect(violations).toEqual([]);
  });
});
