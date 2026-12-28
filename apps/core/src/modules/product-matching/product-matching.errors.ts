import { ConflictError } from '@app/shared';
import { MatchingPolicyDto } from './dto/upsert-matching.dto';

export interface StoredVariantMatching {
  variantId: string;
  links: { skuId: string; skuName?: string; skuCode?: string; quantity: number }[];
  policy: MatchingPolicyDto;
}

export class VariantAlreadyLiveError extends ConflictError {
  constructor() {
    super('이미 판매 중인 옵션이 있어요');
  }

  getErrorCode(): string {
    return 'VARIANT_ALREADY_LIVE';
  }
}

export class VariantLinksChangedError extends ConflictError {
  constructor(readonly variants: StoredVariantMatching[]) {
    super(`그사이 재고 연결이나 판매 방식이 바뀐 옵션이 ${variants.length}개 있어요`);
  }

  getErrorCode(): string {
    return 'VARIANT_LINKS_CHANGED';
  }
}

export class HeldStockChangedError extends ConflictError {
  constructor(readonly variantIds: string[]) {
    super(`그사이 재고 연결이나 판매 방식이 바뀐 옵션이 ${variantIds.length}개 있어요`);
  }

  getErrorCode(): string {
    return 'HELD_STOCK_CHANGED';
  }
}

export class HeldStockNotAppliedError extends ConflictError {
  constructor(readonly variantIds: string[]) {
    super(`쇼핑몰에 반영됐지만 재고 연결이나 판매 방식이 들어가지 않은 옵션이 ${variantIds.length}개 있어요`);
  }

  getErrorCode(): string {
    return 'HELD_STOCK_NOT_APPLIED';
  }
}
