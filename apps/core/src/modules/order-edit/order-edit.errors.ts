import { ConflictError } from '@app/shared';
import type { OrderEditRefusal } from './order-edit.types';

/** 적용 시점에 거절된 편집 — 코드는 거절 이유 그대로(`ORDER_EDIT_*`) */
export class OrderEditRefusedError extends ConflictError {
  private readonly code: OrderEditRefusal['code'];

  constructor(refusal: OrderEditRefusal) {
    super(refusal.message);
    this.code = refusal.code;
  }

  getErrorCode(): string {
    return this.code;
  }
}

/** 미리 본 뒤 주문·상자·배정이 바뀌었다 — 다시 미리 봐야 한다 */
export class OrderEditPreviewStaleError extends ConflictError {
  constructor() {
    super('미리 본 뒤 주문이나 상자가 바뀌었습니다. 다시 미리 보고 적용해 주세요');
  }

  getErrorCode(): string {
    return 'ORDER_EDIT_PREVIEW_STALE';
  }
}
