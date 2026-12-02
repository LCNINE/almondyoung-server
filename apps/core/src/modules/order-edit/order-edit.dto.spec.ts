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
  });

  it('rejects an unknown kind', async () => {
    expect(await errorsOf({ kind: 'delete_order' })).toBeGreaterThan(0);
  });

  it('rejects a tier outside the four', async () => {
    expect(await errorsOf({ kind: 'allocation_tier', tier: 'vip' })).toBeGreaterThan(0);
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
});
