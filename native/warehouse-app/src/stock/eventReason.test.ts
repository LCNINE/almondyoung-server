import { expect, it } from 'vitest';
import { eventReason } from './api';

const id = '052c3508-0141-44d6-9b8b-b9fe38f9276f';

it.each([
  [{ reason: 'simple_inbound', memo: '테스트' }, '간편입고 · 테스트'],
  [{ reason: 'inbound_shipment', memo: '눌림' }, '선적 입고 · 눌림'],
  [{ reason: 'simple_inbound', memo: null }, '간편입고'],
  [{ reason: `Shipment ${id} dispatched`, memo: '눌림' }, '송장 발송'],
  [{ reason: `REVERSAL of ${id}` }, '취소 기록'],
  [{ reason: `REVERSAL of ${id}: CANCEL` }, '취소 기록'],
  [{ reason: `REVERSAL of ${id}: 잘못 셈` }, '잘못 셈'],
  [{ reason: '출고 · 파손' }, '출고 · 파손'],
  [{ reason: null }, null],
])('%o → %s', (event, text) => {
  expect(eventReason(event)).toBe(text);
});
