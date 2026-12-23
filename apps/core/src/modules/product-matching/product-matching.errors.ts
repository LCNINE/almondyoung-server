import { ConflictError } from '@app/shared';

export class VariantAlreadyLiveError extends ConflictError {
  constructor() {
    super('이미 판매 중인 옵션이 있어요');
  }

  getErrorCode(): string {
    return 'VARIANT_ALREADY_LIVE';
  }
}
