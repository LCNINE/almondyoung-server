import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrderEditApplyRequestDto, OrderEditPreviewRequestDto } from './dto/order-edit.dto';

const ID = '11111111-1111-4111-8111-111111111111';

async function errorsOf(edit: unknown): Promise<number> {
  const dto = plainToInstance(OrderEditPreviewRequestDto, { salesOrderId: ID, edit });
  return (await validate(dto)).length;
}

describe('order edit DTO', () => {
  it('accepts each kind', async () => {
    expect(await errorsOf({ kind: 'allocation_tier', tier: 'priority', fulfillmentOrderItemIds: [ID] })).toBe(0);
    expect(
      await errorsOf({ kind: 'line_composition', salesOrderLineId: ID, items: [{ skuId: ID, qtyPerUnit: 2 }] }),
    ).toBe(0);
    expect(await errorsOf({ kind: 'split_unreserved', shipmentId: ID })).toBe(0);
    expect(await errorsOf({ kind: 'split', shipmentId: ID, moves: [{ shipmentLineId: ID, qty: 1 }] })).toBe(0);
    expect(await errorsOf({ kind: 'direct_delivery', shipmentId: ID, supplierId: ID })).toBe(0);
    expect(
      await errorsOf({ kind: 'direct_delivery_dispatch', shipmentId: ID, carrier: 'HANJIN', trackingNo: '123' }),
    ).toBe(0);
    expect(await errorsOf({ kind: 'direct_delivery_return', shipmentId: ID })).toBe(0);
    expect(await errorsOf({ kind: 'recipient', entrancePassword: '#1234' })).toBe(0);
    expect(await errorsOf({ kind: 'consolidate', shipmentId: ID, withShipmentIds: [ID] })).toBe(0);
  });

  it('requires carrier and tracking number to dispatch', async () => {
    expect(await errorsOf({ kind: 'direct_delivery_dispatch', shipmentId: ID })).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'direct_delivery_dispatch', shipmentId: ID, carrier: 'HANJIN' })).toBeGreaterThan(0);
    expect(
      await errorsOf({ kind: 'direct_delivery_dispatch', shipmentId: ID, carrier: 'NOPE', trackingNo: '1' }),
    ).toBeGreaterThan(0);
  });

  it('rejects an unknown kind', async () => {
    expect(await errorsOf({ kind: 'delete_order' })).toBeGreaterThan(0);
  });

  it('rejects a tier outside the four', async () => {
    expect(await errorsOf({ kind: 'allocation_tier', tier: 'vip' })).toBeGreaterThan(0);
  });

  it('rejects a missing edit and an array edit', async () => {
    expect(await errorsOf(undefined)).toBeGreaterThan(0);
    expect(await errorsOf([{ kind: 'split_unreserved', shipmentId: ID }])).toBeGreaterThan(0);
    for (const edit of [undefined, [{ kind: 'split_unreserved', shipmentId: ID }]]) {
      const apply = plainToInstance(OrderEditApplyRequestDto, {
        salesOrderId: ID,
        edit,
        reason: '고객 요청',
        previewToken: 'abc',
      });
      expect((await validate(apply)).length).toBeGreaterThan(0);
    }
  });

  it('limits reasonCode to 96 characters on apply', async () => {
    const base = {
      salesOrderId: ID,
      edit: { kind: 'split_unreserved', shipmentId: ID },
      reason: '고객 요청',
      previewToken: 'abc',
    };
    expect(
      await validate(plainToInstance(OrderEditApplyRequestDto, { ...base, reasonCode: 'a'.repeat(96) })),
    ).toHaveLength(0);
    expect(
      (await validate(plainToInstance(OrderEditApplyRequestDto, { ...base, reasonCode: 'a'.repeat(97) }))).length,
    ).toBeGreaterThan(0);
  });

  it('requires reason and previewToken on apply', async () => {
    const dto = plainToInstance(OrderEditApplyRequestDto, {
      salesOrderId: ID,
      edit: { kind: 'split_unreserved', shipmentId: ID },
    });
    expect((await validate(dto)).length).toBeGreaterThan(0);
    const ok = plainToInstance(OrderEditApplyRequestDto, {
      salesOrderId: ID,
      edit: { kind: 'split_unreserved', shipmentId: ID },
      reason: '고객 요청',
      previewToken: 'abc',
    });
    expect(await validate(ok)).toHaveLength(0);
  });

  const ADDRESS = {
    recipientName: '김가나',
    phone: '010-1111-2222',
    postalCode: '04524',
    roadAddress: '서울 중구 세종대로 110',
    detailAddress: '1층',
  };

  it('accepts a recipient edit with only a password', async () => {
    expect(await errorsOf({ kind: 'recipient', entrancePassword: '1234#' })).toBe(0);
    expect(await errorsOf({ kind: 'recipient', recipientSnapshot: ADDRESS })).toBe(0);
  });

  it('rejects an empty recipient edit', async () => {
    expect(await errorsOf({ kind: 'recipient' })).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'recipient', entrancePassword: '   ' })).toBeGreaterThan(0);
  });

  it('rejects an incomplete address', async () => {
    const withoutPhone = { ...ADDRESS, phone: undefined };
    expect(await errorsOf({ kind: 'recipient', recipientSnapshot: withoutPhone })).toBeGreaterThan(0);
  });

  it('accepts a split edit and rejects a zero quantity move', async () => {
    expect(await errorsOf({ kind: 'split', shipmentId: ID, moves: [{ shipmentLineId: ID, qty: 2 }] })).toBe(0);
    expect(await errorsOf({ kind: 'split', shipmentId: ID, moves: [{ shipmentLineId: ID, qty: 0 }] })).toBeGreaterThan(
      0,
    );
  });

  it('rejects an empty move list', async () => {
    expect(await errorsOf({ kind: 'split', shipmentId: ID, moves: [] })).toBeGreaterThan(0);
  });
});

describe('order edit DTO — consolidate', () => {
  it('accepts a consolidate edit and rejects empty, too many or malformed lists', async () => {
    expect(await errorsOf({ kind: 'consolidate', shipmentId: ID, withShipmentIds: [ID] })).toBe(0);
    expect(await errorsOf({ kind: 'consolidate', shipmentId: ID, withShipmentIds: [] })).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'consolidate', shipmentId: ID, withShipmentIds: ['nope'] })).toBeGreaterThan(0);
    expect(
      await errorsOf({ kind: 'consolidate', shipmentId: ID, withShipmentIds: Array.from({ length: 21 }, () => ID) }),
    ).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'consolidate', withShipmentIds: [ID] })).toBeGreaterThan(0);
  });

  describe('direct_delivery', () => {
    const base = { kind: 'direct_delivery', shipmentId: ID, supplierId: ID };

    it('accepts a whole box and a box with chosen lines', async () => {
      expect(await errorsOf(base)).toBe(0);
      expect(
        await errorsOf({ ...base, moves: [{ shipmentLineId: ID, qty: 1 }], carrier: 'HANJIN', trackingNo: 'T1' }),
      ).toBe(0);
    });

    it('rejects a tracking number without a carrier', async () => {
      expect(await errorsOf({ ...base, trackingNo: 'T1' })).toBeGreaterThan(0);
      expect(await errorsOf({ ...base, carrier: 'HANJIN' })).toBeGreaterThan(0);
    });

    it('rejects a tracking number that has nothing but dashes and spaces', async () => {
      for (const trackingNo of ['-', '- -', '   ', '---']) {
        expect(await errorsOf({ ...base, carrier: 'HANJIN', trackingNo })).toBeGreaterThan(0);
      }
      expect(await errorsOf({ ...base, carrier: 'HANJIN', trackingNo: '1234-5678' })).toBe(0);
    });

    it('rejects empty moves and a zero quantity', async () => {
      expect(await errorsOf({ ...base, moves: [] })).toBeGreaterThan(0);
      expect(await errorsOf({ ...base, moves: [{ shipmentLineId: ID, qty: 0 }] })).toBeGreaterThan(0);
    });
  });
});

describe('order edit DTO — direct_delivery_dispatch', () => {
  const base = { kind: 'direct_delivery_dispatch', shipmentId: ID, carrier: 'HANJIN' };

  it('rejects a tracking number that has nothing but dashes and spaces', async () => {
    expect(await errorsOf({ ...base, trackingNo: 'T1' })).toBe(0);
    for (const trackingNo of ['-', '- -', '   ']) {
      expect(await errorsOf({ ...base, trackingNo })).toBeGreaterThan(0);
    }
  });
});

describe('order edit DTO — apply reason length', () => {
  const base = { salesOrderId: ID, edit: { kind: 'split_unreserved', shipmentId: ID }, previewToken: 'abc' };

  it('limits reason to 480 characters so the direct takeover prefix still fits varchar(500)', async () => {
    expect(
      await validate(plainToInstance(OrderEditApplyRequestDto, { ...base, reason: '가'.repeat(480) })),
    ).toHaveLength(0);
    expect(
      (await validate(plainToInstance(OrderEditApplyRequestDto, { ...base, reason: '가'.repeat(481) }))).length,
    ).toBeGreaterThan(0);
  });
});

describe('order edit DTO — cancel', () => {
  it('accepts a cancel with lines', async () => {
    expect(await errorsOf({ kind: 'cancel', cancelReason: 'CUSTOMER_REQUEST' })).toBe(0);
    expect(
      await errorsOf({
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: ID, quantity: 2 }],
        alreadyRefundedAmount: 1000,
      }),
    ).toBe(0);
  });

  it('rejects an unknown cancel reason', async () => {
    expect(await errorsOf({ kind: 'cancel', cancelReason: 'CHANNEL_CANCEL' })).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'cancel' })).toBeGreaterThan(0);
  });

  it('rejects a zero quantity cancel line', async () => {
    expect(
      await errorsOf({ kind: 'cancel', cancelReason: 'OTHER', lines: [{ salesOrderLineId: ID, quantity: 0 }] }),
    ).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'cancel', cancelReason: 'OTHER', lines: [] })).toBeGreaterThan(0);
    expect(
      await errorsOf({ kind: 'cancel', cancelReason: 'OTHER', lines: [{ salesOrderLineId: 'x', quantity: 1 }] }),
    ).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'cancel', cancelReason: 'OTHER', alreadyRefundedAmount: 0 })).toBeGreaterThan(0);
  });
});

describe('order edit DTO — send_extra', () => {
  it('accepts a resend', async () => {
    expect(
      await errorsOf({ kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: ID, quantity: 1 }] }),
    ).toBe(0);
    expect(await errorsOf({ kind: 'send_extra', reason: 'sample', lines: [{ variantId: ID, quantity: 999 }] })).toBe(0);
  });

  it('rejects an unknown extra send reason', async () => {
    expect(
      await errorsOf({ kind: 'send_extra', reason: 'exchange', lines: [{ resendOfLineId: ID, quantity: 1 }] }),
    ).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'send_extra', lines: [{ resendOfLineId: ID, quantity: 1 }] })).toBeGreaterThan(0);
  });

  it('rejects a zero quantity extra line', async () => {
    expect(
      await errorsOf({ kind: 'send_extra', reason: 'damaged', lines: [{ resendOfLineId: ID, quantity: 0 }] }),
    ).toBeGreaterThan(0);
    expect(
      await errorsOf({ kind: 'send_extra', reason: 'service', lines: [{ variantId: ID, quantity: 1000 }] }),
    ).toBeGreaterThan(0);
    expect(await errorsOf({ kind: 'send_extra', reason: 'missing', lines: [] })).toBeGreaterThan(0);
    expect(
      await errorsOf({ kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: 'x', quantity: 1 }] }),
    ).toBeGreaterThan(0);
    expect(
      await errorsOf({
        kind: 'send_extra',
        reason: 'missing',
        lines: Array.from({ length: 21 }, () => ({ resendOfLineId: ID, quantity: 1 })),
      }),
    ).toBeGreaterThan(0);
  });
});
