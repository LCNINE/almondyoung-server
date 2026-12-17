import type { DirectDeliveryBlockerDto } from '../../fulfillment/dto/one-order-direct.dto';
import type { OrderEditRefusal } from '../order-edit.types';

/** 문구가 고정인 판정 코드 — `not_draft` 는 동작에 따라 달라 `notDraftRefusal` 이 따로 정한다 */
const ORDER: ReadonlyArray<{ code: DirectDeliveryBlockerDto['code']; refusal: OrderEditRefusal }> = [
  { code: 'sellmate_handed_over', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '셀메이트가 내보내는 주문입니다' } },
  {
    code: 'allocation_excluded',
    refusal: {
      code: 'ORDER_EDIT_BLOCKED',
      message: '배정에서 뺀 상품이 담긴 상자입니다. 시스템 관리자에게 알려 주세요',
    },
  },
  {
    code: 'shipping_hold',
    refusal: {
      code: 'ORDER_EDIT_BLOCKED',
      message: '발송 보류 중인 상자입니다. 주문 상담이나 주문내역에서 보류를 풀어 주세요',
    },
  },
  { code: 'drop_shipped', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '입점사 직배 상품이 섞여 있습니다' } },
  {
    code: 'recipient_incomplete',
    refusal: { code: 'ORDER_EDIT_BLOCKED', message: '받는 분 정보가 모자랍니다. 배송지를 먼저 고치세요' },
  },
  { code: 'no_warehouse', refusal: { code: 'ORDER_EDIT_BLOCKED', message: '창고가 정해지지 않은 상자입니다' } },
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

/** 판정 코드의 우선순위 — 여럿이면 앞선 것을 보인다 */
const ORDER_CODES: ReadonlyArray<DirectDeliveryBlockerDto['code']> = [
  'sellmate_handed_over',
  'allocation_excluded',
  'shipping_hold',
  'drop_shipped',
  'recipient_incomplete',
  'no_warehouse',
  'not_draft',
  'active_work',
  'active_waybill',
  'recovery',
];

export type DirectAction = 'takeover' | 'dispatch' | 'return';

/** `not_draft` 는 «작성 중이 아님» 과 «주인이 맞지 않음» 을 한 코드로 묶는다 — 동작과 상자 주인에 따라 안내가 갈린다 */
function notDraftRefusal(action: DirectAction, box: { supplierBox: boolean }): OrderEditRefusal {
  if (action === 'takeover') {
    return {
      code: 'ORDER_EDIT_BOX_NOT_DRAFT',
      message: box.supplierBox
        ? '이미 공급처 상자입니다'
        : '작성 중인 상자만 직배로 넘길 수 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
    };
  }
  return {
    code: 'ORDER_EDIT_BOX_NOT_DRAFT',
    message: box.supplierBox ? '이미 발송된 상자입니다' : '공급처 상자가 아닙니다 — 먼저 직배로 넘기세요',
  };
}

/** 직배 판정 코드 → 관문 거절. 막는 것이 없으면 null. 직배 넘기기·송장 넣기·되돌리기가 함께 쓴다 */
export function directBlockerRefusal(
  blockers: DirectDeliveryBlockerDto[],
  action: DirectAction,
  box: { supplierBox: boolean },
): OrderEditRefusal | null {
  const present = new Set(blockers.map((b) => b.code));
  const first = ORDER_CODES.find((code) => present.has(code));
  if (first === undefined) return null;
  if (first === 'not_draft') return notDraftRefusal(action, box);
  const refusal = ORDER.find((entry) => entry.code === first)?.refusal ?? null;
  const otherOrdersInBox = blockers.find((entry) => entry.code === first)?.otherOrdersInBox;
  if (refusal && otherOrdersInBox && (first === 'shipping_hold' || first === 'allocation_excluded')) {
    return { ...refusal, message: `${refusal.message}. 함께 묶인 다른 주문이 보류 중일 수 있어요` };
  }
  return refusal;
}
