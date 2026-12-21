import { useUpdateSku } from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { runEach, type BatchResult } from '../utils/batch';
import { targetName } from '../utils/selection';
import { skuErrorText } from '../utils/sku-write';
import { StockError } from '../utils/stock-write';

export type StockLinkOption = Pick<
  StockSummaryGroupSkuDto,
  'skuId' | 'skuName' | 'stockType'
>;
export type StockLinkTarget = {
  group: Pick<StockSummaryGroupDto, 'groupName'>;
  sku: StockLinkOption;
};
export type StockLink = 'physical' | 'infinite';

export const canLink = ({ stockType }: Pick<StockLinkOption, 'stockType'>) =>
  stockType !== 'drop_shipped' && stockType !== 'consignment';

export function useStockLinkBatch() {
  const update = useUpdateSku({ networkMode: 'always' });

  const run = (
    targets: StockLinkTarget[],
    stockType: StockLink,
    beforeEach?: () => void
  ): Promise<BatchResult> =>
    runEach(targets, targetName, async ({ sku }) => {
      if (!canLink(sku)) {
        return { skip: '직배송·위탁 옵션은 바꾸지 않았어요' };
      }

      beforeEach?.();

      try {
        await update.mutateAsync({ id: sku.skuId, data: { stockType } });
      } catch (err) {
        throw new StockError(skuErrorText(err));
      }

      return 'done';
    });

  return { run };
}
