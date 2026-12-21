import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { parseServerError } from '@/lib/api/server-error';
import { useUpdateSku } from '@/lib/services/inventory';
import type {
  SkuResponseDto,
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { runEach, type BatchResult } from '../utils/batch';
import { targetName } from '../utils/selection';
import { skuErrorText } from '../utils/sku-write';
import { StockError } from '../utils/stock-write';

export type StockLinkTarget = {
  group: Pick<StockSummaryGroupDto, 'groupName'>;
  sku: Pick<StockSummaryGroupSkuDto, 'skuId' | 'skuName'>;
};
export type StockLink = 'physical' | 'infinite';

export const canLink = ({ stockType }: Pick<SkuResponseDto, 'stockType'>) =>
  stockType !== 'drop_shipped' && stockType !== 'consignment';

async function readSku(id: string): Promise<SkuResponseDto> {
  try {
    return await skusClient.getSku(id);
  } catch (err) {
    throw new StockError(
      parseServerError(err).status === 404
        ? skuErrorText(err)
        : '옵션 정보를 읽지 못해 바꾸지 않았어요'
    );
  }
}

export function useStockLinkBatch() {
  const update = useUpdateSku({ networkMode: 'always' });

  const run = (
    targets: StockLinkTarget[],
    stockType: StockLink,
    on: { beforeEach?: () => void; beforeWrite?: () => void } = {}
  ): Promise<BatchResult> =>
    runEach(targets, targetName, async ({ sku }) => {
      on.beforeEach?.();

      if (!canLink(await readSku(sku.skuId))) {
        return { skip: '직배송·위탁 옵션은 바꾸지 않았어요' };
      }

      on.beforeEach?.();
      on.beforeWrite?.();

      try {
        await update.mutateAsync({ id: sku.skuId, data: { stockType } });
      } catch (err) {
        throw new StockError(skuErrorText(err));
      }

      return 'done';
    });

  return { run };
}
