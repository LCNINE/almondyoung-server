import type { DbTx } from '../../inventory/schema/inventory.schema';
import type { AllocationTierManager } from '../../fulfillment/allocation-tier/allocation-tier.manager';
import type { AllocationTierReader } from '../../fulfillment/allocation-tier/allocation-tier.reader';
import type { OrderEditTargetReader } from '../order-edit-target.reader';
import { AllocationTierEditHandler } from './allocation-tier.handler';

describe('AllocationTierEditHandler 배정 제외 경계', () => {
  it('제외 표지가 있으면 같은 순위여도 편집 미리보기를 거절한다', async () => {
    const tiers = {
      preview: jest.fn().mockResolvedValue({ blocked: 'allocation_excluded', nothingToChange: true }),
    } as unknown as AllocationTierReader;
    const targets = {
      orderState: jest.fn().mockResolvedValue({ fulfillmentOrderId: 'fulfillment-order' }),
    } as unknown as OrderEditTargetReader;
    const handler = new AllocationTierEditHandler(tiers, {} as AllocationTierManager, targets);

    await expect(
      handler.preview({} as DbTx, 'sales-order', { kind: 'allocation_tier', tier: 'hold' }),
    ).resolves.toEqual({
      refusal: {
        code: 'ORDER_EDIT_BLOCKED',
        message: '배정 제외를 해제한 뒤 순위를 바꿔 주세요',
      },
    });
  });
});
