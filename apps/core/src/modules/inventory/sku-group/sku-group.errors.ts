import { ConflictError } from '@app/shared';

export class SkuGroupNotEmptyError extends ConflictError {
  constructor() {
    super('옵션이 남아 있어 상품을 지우지 않았어요');
  }

  getErrorCode(): string {
    return 'SKU_GROUP_NOT_EMPTY';
  }
}
