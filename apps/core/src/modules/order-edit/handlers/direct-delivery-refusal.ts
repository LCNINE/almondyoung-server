import type { DirectDeliveryBlockerDto } from '../../fulfillment/dto/one-order-direct.dto';
import type { OrderEditRefusal } from '../order-edit.types';

/** 직배 판정 코드의 우선순위 — 여럿이면 앞선 것을 보인다 */
const ORDER: ReadonlyArray<{ code: DirectDeliveryBlockerDto['code']; refusal: OrderEditRefusal }> = [
  { code: 'sellmate_handed_over', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '셀메이트가 내보내는 주문입니다' } },
  { code: 'drop_shipped', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '입점사 직배 상품이 섞여 있습니다' } },
  {
    code: 'recipient_incomplete',
    refusal: { code: 'ORDER_EDIT_BLOCKED', message: '받는 분 정보가 모자랍니다. 배송지를 먼저 고치세요' },
  },
  { code: 'no_warehouse', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '창고가 정해지지 않은 상자입니다' } },
  {
    code: 'not_draft',
    refusal: {
      code: 'ORDER_EDIT_BOX_NOT_DRAFT',
      message: '작성 중인 상자만 직배로 넘길 수 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
    },
  },
  {
    code: 'active_work',
    refusal: {
      code: 'ORDER_EDIT_BOX_IN_WORK',
      message: '배치 작업 중인 상자입니다. 출고 준비에서 작업에서 뺀 뒤 다시 하세요',
    },
  },
  {
    code: 'active_waybill',
    refusal: { code: 'ORDER_EDIT_BOX_IN_WORK', message: '송장이 살아 있습니다. 송장을 무효로 한 뒤 다시 하세요' },
  },
  {
    code: 'recovery',
    refusal: { code: 'ORDER_EDIT_BOX_IN_WORK', message: '복구가 필요한 상자입니다. 복구를 마친 뒤 다시 하세요' },
  },
];

/** 직배 판정 코드 → 관문 거절. 막는 것이 없으면 null. 직배 넘기기·합치기 직배(Task 6)가 함께 쓴다 */
export function directBlockerRefusal(blockers: DirectDeliveryBlockerDto[]): OrderEditRefusal | null {
  const present = new Set(blockers.map((b) => b.code));
  return ORDER.find((entry) => present.has(entry.code))?.refusal ?? null;
}
