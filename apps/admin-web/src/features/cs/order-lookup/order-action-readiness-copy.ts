import type { ActionReadiness } from './order-action-readiness.client';

const PERMISSION_LABELS: Record<string, string> = {
  'order.order.edit': '주문 편집',
  'order.order.cancel': '주문 취소',
  'fulfillment.shipment.override_recipient': '수령인 정보 정정',
  'order.matching.write': '상품매칭',
  'order.claim.write': '추가 발송',
  'fulfillment.order.hold': '출고 보류',
};

const REASONS: Record<string, string> = {
  CANCEL_NO_QUANTITY:
    '취소할 수량이 없습니다. 이미 받은 상품은 반품·교환으로 진행하세요.',
  RECIPIENT_NO_BOX:
    '배송지를 바꿀 상자가 없습니다. 출고주문과 상자 상태를 확인하세요.',
  RECIPIENT_HANDED_OFF: '입점사에 넘긴 상자입니다. 입점사에 직접 알리세요.',
  RECIPIENT_BOX_NOT_DRAFT:
    '작성 중인 상자만 배송지를 바꿀 수 있습니다. 출고 준비에서 빼기 뒤 다시 하세요.',
  ORDER_EDIT_NOTHING_TO_CHANGE:
    '바꿀 상품 줄이 없습니다. 주문 상품을 확인하세요.',
  LINE_COMPOSITION_NO_REMAINING:
    '취소되지 않고 남은 수량이 없어 바꿀 수 없습니다. 취소 내역을 확인하세요.',
  ORDER_EDIT_BOX_NOT_DRAFT:
    '작성 중이 아닌 상자에 담겨 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
  ORDER_EDIT_BOX_DISPATCHED:
    '이미 나간 상자에 담겨 있어 바꿀 수 없습니다. 받은 상품은 반품·교환이 되는지 확인하고, 아직 창고에 있으면 출고 담당자에게 알리세요.',
  ORDER_EDIT_BOX_UNAVAILABLE:
    '상자가 실패했거나 복구 중입니다. 상자 작업 기록을 확인하고 출고 담당자에게 넘기세요.',
  ORDER_EDIT_BLOCKED: '입점사 상자에 담긴 상품은 바꿀 수 없습니다',
  SEND_EXTRA_NO_FULFILLMENT_ORDER:
    '출고주문이 생긴 뒤 보낼 것을 더할 수 있습니다.',
  SEND_EXTRA_NOT_WAREHOUSE:
    '창고에서 내보내는 주문이 아니어서 더 보낼 수 없습니다.',
  SEND_EXTRA_MULTI_FO:
    '출고주문이 여러 개입니다. 주문 담당자가 출고주문을 확인해야 합니다.',
  SEND_EXTRA_NO_REMAINING:
    '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
  NO_ORDER: '처리할 출고주문이 없습니다.',
  SUPPLIER_BOX: '공급처 상자는 보류할 수 없습니다. 공급처 담당자에게 넘기세요.',
  SELLMATE_BOX:
    '셀메이트가 출고하는 상자는 보류할 수 없습니다. 셀메이트에서 확인하세요.',
  IN_PROGRESS:
    '이미 출고 준비가 진행 중입니다. 출고 준비 상태를 먼저 확인하세요.',
};

export function readinessReason(verdict: ActionReadiness): string | null {
  if (verdict.state === 'can_start') return null;
  if (verdict.state === 'hidden') return null;

  if (verdict.requiredPermissions.length > 0) {
    const labels = verdict.requiredPermissions.map(
      (key) => PERMISSION_LABELS[key] ?? '작업 권한'
    );
    return `필요한 권한: ${[...new Set(labels)].join(', ')}. 권한 있는 담당자에게 넘기세요.`;
  }

  if (
    verdict.reasonCode === 'ORDER_EDIT_BOX_IN_WORK' &&
    verdict.reasonMessage
  ) {
    return verdict.reasonMessage;
  }

  return (
    (verdict.reasonCode && REASONS[verdict.reasonCode]) ??
    '지금은 작업을 시작할 수 없습니다. 주문과 상자 상태를 다시 확인하세요.'
  );
}
