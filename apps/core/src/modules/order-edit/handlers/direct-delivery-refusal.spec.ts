import { directBlockerRefusal } from './direct-delivery-refusal';

describe('directBlockerRefusal', () => {
  it('returns null when nothing blocks', () => {
    expect(directBlockerRefusal([])).toBeNull();
  });

  it.each([
    ['sellmate_handed_over', 'ORDER_EDIT_BLOCKED', '셀메이트가 내보내는 주문입니다'],
    ['drop_shipped', 'ORDER_EDIT_BLOCKED', '입점사 직배 상품이 섞여 있습니다'],
    ['recipient_incomplete', 'ORDER_EDIT_BLOCKED', '받는 분 정보가 모자랍니다. 배송지를 먼저 고치세요'],
    ['no_warehouse', 'ORDER_EDIT_BLOCKED', undefined],
    ['not_draft', 'ORDER_EDIT_BOX_NOT_DRAFT', undefined],
    ['active_work', 'ORDER_EDIT_BOX_IN_WORK', undefined],
    ['active_waybill', 'ORDER_EDIT_BOX_IN_WORK', undefined],
    ['recovery', 'ORDER_EDIT_BOX_IN_WORK', undefined],
  ] as const)('maps %s to %s', (code, refusalCode, message) => {
    const refusal = directBlockerRefusal([{ code }]);
    expect(refusal?.code).toBe(refusalCode);
    if (message) expect(refusal?.message).toBe(message);
  });

  it('picks the first by the fixed order when several block', () => {
    expect(
      directBlockerRefusal([{ code: 'active_waybill' }, { code: 'not_draft' }, { code: 'drop_shipped' }]),
    ).toMatchObject({
      code: 'ORDER_EDIT_BLOCKED',
      message: '입점사 직배 상품이 섞여 있습니다',
    });
    expect(directBlockerRefusal([{ code: 'recovery' }, { code: 'not_draft' }])?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
  });
});
