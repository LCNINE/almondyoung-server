import { readinessReason } from './order-action-readiness-copy';

it('모르는 Core 사유 코드는 원문을 드러내지 않고 현장 안내로 바꾼다', () => {
  const message = readinessReason({
    state: 'blocked',
    reasonCode: 'UNKNOWN_INTERNAL_CODE',
    requiredPermissions: [],
  });

  expect(message).toContain('주문과 상자 상태를 다시 확인');
  expect(message).not.toContain('UNKNOWN_INTERNAL_CODE');
});

it('쓰기 권한이 부족하면 내부 키 대신 업무 이름을 보여준다', () => {
  const message = readinessReason({
    state: 'blocked',
    reasonCode: 'ORDER_EDIT_NOT_PERMITTED',
    requiredPermissions: ['order.order.edit', 'fulfillment.order.hold'],
  });

  expect(message).toContain('주문 편집, 출고 보류');
  expect(message).not.toContain('fulfillment.order.hold');
});

it('전량 취소된 주문의 추가 발송은 미리보기와 같은 이유로 안내한다', () => {
  const message = readinessReason({
    state: 'blocked',
    reasonCode: 'SEND_EXTRA_NO_REMAINING',
    requiredPermissions: [],
  });

  expect(message).toBe(
    '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.'
  );
});
