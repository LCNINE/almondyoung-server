import { isBlockingBox } from '../fulfillment/line-composition-edit/line-composition-edit.types';
import type { BoxOfLine } from '../fulfillment/line-composition-edit/line-composition-edit.types';
import type { OrderEditRefusal } from './order-edit.types';

export const DISPATCHED_BOX_STATUSES = ['shipped', 'in_transit', 'delivered'] as const;

export const LINE_COMPOSITION_DISPATCHED_BOX: OrderEditRefusal = {
  code: 'ORDER_EDIT_BOX_DISPATCHED',
  message:
    '이미 나간 상자에 담겨 있어 바꿀 수 없습니다. 받은 상품은 반품·교환이 되는지 확인하고, 아직 창고에 있으면 출고 담당자에게 알리세요.',
};

export const LINE_COMPOSITION_UNAVAILABLE_BOX: OrderEditRefusal = {
  code: 'ORDER_EDIT_BOX_UNAVAILABLE',
  message: '상자가 실패했거나 복구 중입니다. 상자 작업 기록을 확인하고 출고 담당자에게 넘기세요.',
};

export const LINE_COMPOSITION_NOT_DRAFT_BOX: OrderEditRefusal = {
  code: 'ORDER_EDIT_BOX_NOT_DRAFT',
  message: '작성 중이 아닌 상자에 담겨 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
};

/** 같은 줄의 상자가 여럿이면 되돌릴 수 있는 상자가 있어도 이미 나간 몫을 먼저 알린다. */
export function lineCompositionBoxRefusal(boxes: readonly BoxOfLine[]): OrderEditRefusal | undefined {
  if (boxes.some((box) => DISPATCHED_BOX_STATUSES.some((status) => status === box.status))) {
    return LINE_COMPOSITION_DISPATCHED_BOX;
  }
  if (boxes.some((box) => box.status === 'failed' || box.status === 'recovery_required')) {
    return LINE_COMPOSITION_UNAVAILABLE_BOX;
  }
  if (boxes.some(isBlockingBox)) return LINE_COMPOSITION_NOT_DRAFT_BOX;

  return undefined;
}
