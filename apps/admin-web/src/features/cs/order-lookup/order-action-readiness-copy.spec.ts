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

it('막힌 상품 바꾸기는 미리보기와 같은 이유를 보인다', () => {
  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'LINE_COMPOSITION_NO_REMAINING',
      requiredPermissions: [],
    })
  ).toBe(
    '취소되지 않고 남은 수량이 없어 바꿀 수 없습니다. 취소 내역을 확인하세요.'
  );

  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_NOT_DRAFT',
      requiredPermissions: [],
    })
  ).toBe(
    '작성 중이 아닌 상자에 담겨 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요'
  );
  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_DISPATCHED',
      requiredPermissions: [],
    })
  ).toBe(
    '이미 나간 상자에 담겨 있어 바꿀 수 없습니다. 받은 상품은 반품·교환이 되는지 확인하고, 아직 창고에 있으면 출고 담당자에게 알리세요.'
  );
  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_UNAVAILABLE',
      requiredPermissions: [],
    })
  ).toBe(
    '상자가 실패했거나 복구 중입니다. 상자 작업 기록을 확인하고 출고 담당자에게 넘기세요.'
  );
  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BLOCKED',
      requiredPermissions: [],
    })
  ).toBe('입점사 상자에 담긴 상품은 바꿀 수 없습니다');
  expect(
    readinessReason({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_IN_WORK',
      reasonMessage: '집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요',
      requiredPermissions: [],
    })
  ).toBe('집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요');
});
