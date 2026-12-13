import { parsePendingCancel, pendingCancelStorageKey } from './cancel-recovery';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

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
