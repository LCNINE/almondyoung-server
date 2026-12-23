import { ConflictError } from '@app/shared';

export class VariantAlreadyLiveError extends ConflictError {
  constructor() {
    super('이미 판매 중인 옵션이 있어요');
  }

  getErrorCode(): string {
    return 'VARIANT_ALREADY_LIVE';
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
