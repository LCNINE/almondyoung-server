import {
  parsePendingRecipient,
  pendingRecipientStorageKey,
  serializePendingRecipient,
} from './recipient-recovery';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

it('복구 저장값에는 키·주문·종류·시각만 남기고 PII 원문을 버린다', () => {
  const raw = serializePendingRecipient({
    orderId: ORDER_ID,
    key: KEY,
    kind: 'recipient',
    at: 1_733_993_000_000,
  });

  expect(JSON.parse(raw)).toEqual({
    orderId: ORDER_ID,
    key: KEY,
    kind: 'recipient',
    at: 1_733_993_000_000,
  });
  expect(parsePendingRecipient(raw, ORDER_ID)).toEqual(JSON.parse(raw));
  expect(pendingRecipientStorageKey(ORDER_ID)).toBe(
    `cs-recipient-outcome:${ORDER_ID}`
  );
});

it('다른 주문·다른 종류·잘못된 키는 복구하지 않는다', () => {
  const valid = { orderId: ORDER_ID, key: KEY, kind: 'recipient', at: 1 };

  expect(parsePendingRecipient(JSON.stringify(valid), 'other')).toBeNull();
  expect(
    parsePendingRecipient(
      JSON.stringify({ ...valid, kind: 'cancel' }),
      ORDER_ID
    )
  ).toBeNull();
  expect(
    parsePendingRecipient(JSON.stringify({ ...valid, key: 'bad' }), ORDER_ID)
  ).toBeNull();
});
