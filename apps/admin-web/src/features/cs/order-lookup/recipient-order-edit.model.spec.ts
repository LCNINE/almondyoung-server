import { requirementMet } from '@/lib/auth/mutation-permission';
import { useApplyRecipientOrderEdit } from '@/lib/services/orders/order-edit';
import {
  applyRequestOf,
  classifyRecipientEditFailure,
  recipientEditOf,
} from './recipient-order-edit.model';

const address = {
  recipientName: '테스트 수령인',
  phone: '010-0000-0000',
  postalCode: '01234',
  roadAddress: '테스트로 1',
  detailAddress: '101호',
  deliveryNote: '',
};

const preview = {
  kind: 'recipient' as const,
  allowed: true,
  refusal: null,
  token: 'preview-token',
  effects: [],
};

describe('CS 수령인 주문 편집 경계', () => {
  it('주문 편집과 수령인 변경 권한을 모두 요구한다', () => {
    const requirement = useApplyRecipientOrderEdit.permission;

    expect(requirementMet(new Set(['order.order.edit']), requirement)).toBe(
      false
    );
    expect(
      requirementMet(
        new Set(['fulfillment.shipment.override_recipient']),
        requirement
      )
    ).toBe(false);
    expect(
      requirementMet(
        new Set([
          'order.order.edit',
          'fulfillment.shipment.override_recipient',
        ]),
        requirement
      )
    ).toBe(true);
  });

  it('비밀번호만 바꿀 때 주소 스냅샷을 보내지 않는다', () => {
    const edit = recipientEditOf({
      mode: 'password',
      address,
      entrancePassword: '  #9999  ',
    });

    expect(edit).toEqual({ kind: 'recipient', entrancePassword: '#9999' });
    expect(edit).not.toHaveProperty('recipientSnapshot');
  });

  it('새 주소는 필수 칸이 모두 있어야 하고 비밀번호는 스냅샷 밖에 둔다', () => {
    expect(
      recipientEditOf({
        mode: 'address',
        address: { ...address, postalCode: '' },
        entrancePassword: '',
      })
    ).toBeNull();

    const edit = recipientEditOf({
      mode: 'address',
      address,
      entrancePassword: '#9999',
    });
    expect(edit?.recipientSnapshot).toMatchObject({
      recipientName: '테스트 수령인',
      detailAddress: '101호',
    });
    expect(edit?.recipientSnapshot).not.toHaveProperty('entrancePassword');
    expect(edit?.entrancePassword).toBe('#9999');
  });

  it('배송 메모를 비우면 스냅샷에서 키를 빼 Core가 기존 메모를 지운다', () => {
    const edit = recipientEditOf({
      mode: 'address',
      address,
      entrancePassword: '',
    });

    expect(edit?.recipientSnapshot).not.toHaveProperty('deliveryNote');
  });

  it('허용된 preview와 사유가 있어야 같은 edit로 적용 요청을 만든다', () => {
    const edit = recipientEditOf({
      mode: 'password',
      address,
      entrancePassword: '#9999',
    })!;

    expect(
      applyRequestOf(
        'order-id',
        edit,
        { ...preview, allowed: false },
        '고객 요청'
      )
    ).toBeNull();
    expect(applyRequestOf('order-id', edit, preview, ' ')).toBeNull();
    expect(
      applyRequestOf('order-id', edit, preview, ' 고객 요청 ')
    ).toMatchObject({
      salesOrderId: 'order-id',
      edit,
      previewToken: 'preview-token',
      reason: '고객 요청',
    });
  });

  it.each([
    ['ORDER_EDIT_PREVIEW_STALE', 'stale'],
    ['ORDER_EDIT_IN_PROGRESS', 'in_progress'],
    ['FULFILLMENT_COMMAND_IN_PROGRESS', 'uncertain'],
    ['FULFILLMENT_IDEMPOTENCY_MISMATCH', 'mismatch'],
    ['ORDER_EDIT_BOX_NOT_DRAFT', 'refused'],
  ] as const)('409 %s를 %s로 구분한다', (code, expected) => {
    expect(
      classifyRecipientEditFailure({ statusCode: 409, response: { code } })
    ).toBe(expected);
  });

  it('응답 유실과 5xx는 중복 적용 가능성이 있는 상태로 둔다', () => {
    expect(classifyRecipientEditFailure(new Error('network'))).toBe(
      'uncertain'
    );
    expect(classifyRecipientEditFailure({ statusCode: 503 })).toBe('uncertain');
  });
});
