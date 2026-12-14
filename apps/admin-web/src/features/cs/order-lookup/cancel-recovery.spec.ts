import { parsePendingCancel, pendingCancelStorageKey } from './cancel-recovery';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const LINE_ID = '33333333-3333-4333-8333-333333333333';
const BODY = {
  salesOrderId: ORDER_ID,
  edit: {
    kind: 'cancel',
    cancelReason: 'CUSTOMER_REQUEST',
    lines: [{ salesOrderLineId: LINE_ID, quantity: 1 }],
  },
  previewToken: 'server-token',
  reason: '취소 확인',
  reasonCode: 'CUSTOMER_REQUEST',
};

it('같은 주문의 검증된 키만 결과 조회 대상으로 복구한다', () => {
  expect(
    parsePendingCancel(
      JSON.stringify({ version: 1, orderId: ORDER_ID, key: KEY }),
      ORDER_ID
    )
  ).toEqual({
    version: 1,
    orderId: ORDER_ID,
    key: KEY,
  });
  expect(
    parsePendingCancel(
      JSON.stringify({ version: 1, orderId: 'another', key: KEY }),
      ORDER_ID
    )
  ).toBeNull();
  expect(
    parsePendingCancel(
      JSON.stringify({ version: 1, orderId: ORDER_ID, key: 'invalid' }),
      ORDER_ID
    )
  ).toBeNull();
  expect(parsePendingCancel('broken', ORDER_ID)).toBeNull();
  expect(pendingCancelStorageKey(ORDER_ID)).toBe(
    `cs-cancel-outcome:${ORDER_ID}`
  );
});

it('기존 취소 저장 형식을 검증해 같은 키 outcome 조회에 복구한다', () => {
  const stored = { version: 2, orderId: ORDER_ID, key: KEY, body: BODY };

  expect(parsePendingCancel(JSON.stringify(stored), ORDER_ID)).toEqual(stored);
  expect(
    parsePendingCancel(
      JSON.stringify({ ...stored, body: { ...BODY, salesOrderId: LINE_ID } }),
      ORDER_ID
    )
  ).toBeNull();
  expect(
    parsePendingCancel(
      JSON.stringify({ ...stored, body: { ...BODY, reasonCode: 'OTHER' } }),
      ORDER_ID
    )
  ).toBeNull();
  expect(
    parsePendingCancel(
      JSON.stringify({
        ...stored,
        body: { ...BODY, edit: { ...BODY.edit, lines: [] } },
      }),
      ORDER_ID
    )
  ).toBeNull();
  expect(
    parsePendingCancel(
      JSON.stringify({ ...stored, customerName: '보관 금지' }),
      ORDER_ID
    )
  ).toEqual(stored);
});
