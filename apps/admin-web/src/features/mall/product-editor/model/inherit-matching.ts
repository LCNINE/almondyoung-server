import type {
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import { readSaleDate, readSaleMode } from './sale-mode';

function isDefaultPolicy(policy: StockPolicyDto): boolean {
  return (
    readSaleMode(policy) === 'backorder' &&
    readSaleDate(policy) === null &&
    !policy.alwaysSellableZeroStock &&
    !policy.discontinuing
  );
}

function inheritPolicy(
  item: VariantMatchingBatchItemDto,
  twin: VariantMatchingBatchItemDto
): StockPolicyDto {
  if (item.hasPolicy === undefined || twin.hasPolicy === undefined) {
    return !item.matching && isDefaultPolicy(item.stockPolicy)
      ? twin.stockPolicy
      : item.stockPolicy;
  }

  const marks =
    item.hasPolicy || !twin.hasPolicy ? item.stockPolicy : twin.stockPolicy;
  const flags = !item.matching && twin.matching ? twin.stockPolicy : marks;
  const own = item.matching ? item.stockPolicy : flags;

  return {
    ...marks,
    preStockSellable: own.preStockSellable,
    alwaysSellableZeroStock: own.alwaysSellableZeroStock,
  };
}

export function inheritMatching(
  item: VariantMatchingBatchItemDto,
  twin: VariantMatchingBatchItemDto
): VariantMatchingBatchItemDto {
  if (twin.variantId === item.variantId) {
    return item;
  }

  return {
    ...item,
    matching:
      item.matching ??
      (twin.matching && { ...twin.matching, variantId: item.variantId }),
    stockPolicy: inheritPolicy(item, twin),
  };
}
