import { directBlockerRefusal } from './direct-delivery-refusal';

const WAREHOUSE_BOX = { supplierBox: false };
const SUPPLIER_BOX = { supplierBox: true };

describe('directBlockerRefusal', () => {
  it('returns null when nothing blocks', () => {
    expect(directBlockerRefusal([], 'takeover', WAREHOUSE_BOX)).toBeNull();
  });

  it.each([
    ['sellmate_handed_over', 'ORDER_EDIT_BLOCKED', '셀메이트가 내보내는 주문입니다'],
    ['allocation_excluded', 'ORDER_EDIT_BLOCKED', '배정에서 뺀 상품이 담긴 상자입니다. 시스템 관리자에게 알려 주세요'],
    ['shipping_hold', 'ORDER_EDIT_BLOCKED', '발송 보류 중인 상자입니다. 주문 상담이나 주문내역에서 보류를 풀어 주세요'],
    ['drop_shipped', 'ORDER_EDIT_BLOCKED', '입점사 직배 상품이 섞여 있습니다'],
    ['recipient_incomplete', 'ORDER_EDIT_BLOCKED', '받는 분 정보가 모자랍니다. 배송지를 먼저 고치세요'],
    ['no_warehouse', 'ORDER_EDIT_BLOCKED', undefined],
    ['not_draft', 'ORDER_EDIT_BOX_NOT_DRAFT', undefined],
    ['active_work', 'ORDER_EDIT_BOX_IN_WORK', undefined],
    ['active_waybill', 'ORDER_EDIT_BOX_IN_WORK', undefined],
    ['recovery', 'ORDER_EDIT_BOX_IN_WORK', undefined],
  ] as const)('maps %s to %s', (code, refusalCode, message) => {
    const refusal = directBlockerRefusal([{ code }], 'takeover', WAREHOUSE_BOX);
    expect(refusal?.code).toBe(refusalCode);
    if (message) expect(refusal?.message).toBe(message);
  });

  it('picks the first by the fixed order when several block', () => {
    expect(
      directBlockerRefusal(
        [{ code: 'active_waybill' }, { code: 'not_draft' }, { code: 'drop_shipped' }],
        'takeover',
        WAREHOUSE_BOX,
      ),
    ).toMatchObject({
      code: 'ORDER_EDIT_BLOCKED',
      message: '입점사 직배 상품이 섞여 있습니다',
    });
    expect(directBlockerRefusal([{ code: 'recovery' }, { code: 'not_draft' }], 'takeover', WAREHOUSE_BOX)?.code).toBe(
      'ORDER_EDIT_BOX_NOT_DRAFT',
    );
  });

  it('다른 주문이 함께 담겼으면 그 주문의 보류도 확인하도록 안내한다', () => {
    expect(
      directBlockerRefusal([{ code: 'shipping_hold', otherOrdersInBox: true }], 'takeover', WAREHOUSE_BOX)?.message,
    ).toContain('함께 묶인 다른 주문이 보류 중일 수 있어요');
  });

  describe('not_draft message follows the action', () => {
    const notDraft = [{ code: 'not_draft' as const }];

    it('takeover on a box that is already a supplier box', () => {
      const refusal = directBlockerRefusal(notDraft, 'takeover', SUPPLIER_BOX);
      expect(refusal).toMatchObject({ code: 'ORDER_EDIT_BOX_NOT_DRAFT', message: '이미 공급처 상자입니다' });
    });

    it('takeover on a warehouse box keeps the draft guidance', () => {
      expect(directBlockerRefusal(notDraft, 'takeover', WAREHOUSE_BOX)?.message).toContain(
        '작성 중인 상자만 직배로 넘길 수 있습니다',
      );
    });

    it('dispatch on a warehouse box tells to hand it over first', () => {
      const refusal = directBlockerRefusal(notDraft, 'dispatch', WAREHOUSE_BOX);
      expect(refusal).toMatchObject({
        code: 'ORDER_EDIT_BOX_NOT_DRAFT',
        message: '공급처 상자가 아닙니다 — 먼저 직배로 넘기세요',
      });
    });

    it.each(['dispatch', 'return'] as const)('%s on a shipped box says it already went out', (action) => {
      const refusal = directBlockerRefusal(notDraft, action, SUPPLIER_BOX);
      expect(refusal).toMatchObject({ code: 'ORDER_EDIT_BOX_NOT_DRAFT', message: '이미 발송된 상자입니다' });
    });
  });
});
