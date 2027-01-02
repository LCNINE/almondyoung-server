import { holdActionReadinessOf, orderActionReadinessOf } from './order-action-readiness.policy';

const rights = new Set([
  'order.order.edit',
  'order.order.cancel',
  'fulfillment.shipment.override_recipient',
  'order.matching.write',
  'order.claim.write',
  'fulfillment.order.hold',
]);

it('배송 완료로 취소할 수량이 없으면 취소 시작을 막고 반품 길을 남긴다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'delivered',
    hasLines: true,
    cancelable: false,
    permissions: rights,
  });

  expect(result.cancel).toEqual({
    state: 'blocked',
    reasonCode: 'CANCEL_NO_QUANTITY',
    requiredPermissions: [],
  });
  expect(result.send_extra.state).toBe('can_start');
});

it('일부 미출고 수량이 있으면 배송 완료 표시여도 취소 대상 선택을 연다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'delivered',
    hasLines: true,
    cancelable: true,
    permissions: rights,
  });

  expect(result.cancel.state).toBe('can_start');
});

it('공급처 상자 범위는 보류를 막되 이미 걸린 보류를 푸는 길은 남긴다', () => {
  const blocked = holdActionReadinessOf({ kind: 'blocked', reasonCode: 'SUPPLIER_BOX' }, rights);
  const release = holdActionReadinessOf({ kind: 'release' }, rights);

  expect(blocked.reasonCode).toBe('SUPPLIER_BOX');
  expect(release.state).toBe('can_start');
});

it('읽기만 되는 역할은 필요한 쓰기 권한을 작업별로 반환한다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'paid',
    hasLines: true,
    cancelable: true,
    permissions: new Set(),
  });

  expect(result.cancel.requiredPermissions).toEqual(['order.order.edit', 'order.order.cancel']);
  expect(result.cancel.reasonCode).toBe('ORDER_EDIT_NOT_PERMITTED');
  expect(holdActionReadinessOf({ kind: 'hold' }, new Set()).requiredPermissions).toEqual(['fulfillment.order.hold']);
});

it('닫힌 주문은 새 편집을 숨기고 보류 범위 없음은 숨긴다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'cancelled',
    hasLines: false,
    cancelable: false,
    permissions: rights,
  });

  expect(result.cancel.state).toBe('hidden');
  expect(result.recipient.state).toBe('hidden');
  expect(result.line_composition.state).toBe('hidden');
  expect(result.send_extra.state).toBe('hidden');
  expect(holdActionReadinessOf({ kind: 'none' }, rights).state).toBe('hidden');
});

it('상자가 없거나 창고 출고주문이 없으면 입력창 대신 이유를 준다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'paid',
    hasLines: true,
    cancelable: true,
    recipientReasonCode: 'RECIPIENT_NO_BOX',
    sendExtraReasonCode: 'SEND_EXTRA_NO_FULFILLMENT_ORDER',
    permissions: rights,
  });

  expect(result.recipient).toMatchObject({ state: 'blocked', reasonCode: 'RECIPIENT_NO_BOX' });
  expect(result.send_extra).toMatchObject({ state: 'blocked', reasonCode: 'SEND_EXTRA_NO_FULFILLMENT_ORDER' });
});

it('상품 줄이 모두 막혔으면 미리보기의 거절 코드로 작업 시작을 막는다', () => {
  const result = orderActionReadinessOf({
    orderStatus: 'paid',
    hasLines: true,
    cancelable: true,
    lineCompositionReasonCode: 'ORDER_EDIT_BOX_NOT_DRAFT',
    permissions: rights,
  });

  expect(result.line_composition).toMatchObject({ state: 'blocked', reasonCode: 'ORDER_EDIT_BOX_NOT_DRAFT' });
});
