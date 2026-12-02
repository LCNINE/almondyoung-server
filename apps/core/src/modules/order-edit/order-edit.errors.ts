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

/**
 * 같은 Idempotency-Key 가 다른 취소 본문으로 다시 왔다 — 커널이 그 키로 이미 끝낸 요청과 다르다. 코드는 수기 갈래의 커널
 * (`SalesOrdersService.validateCancellationReplay`)이 같은 경우에 내는 것과 같다
 */
export class OrderEditReplayMismatchError extends ConflictError {
  constructor() {
    super('이 Idempotency-Key 는 다른 취소 요청에 이미 쓰였습니다. 새 키로 다시 미리 보고 적용해 주세요');
  }

  getErrorCode(): string {
    return 'FULFILLMENT_IDEMPOTENCY_MISMATCH';
  }
}

/** 같은 주문을 다른 편집이 고치는 중이다 — 기다리지 않고 바로 거절한다(기다리는 동안 연결을 쥐어 풀을 말리지 않게) */
export class OrderEditInProgressError extends ConflictError {
  constructor() {
    super('같은 주문을 다른 편집이 고치는 중입니다. 잠시 뒤 다시 하세요');
  }

  getErrorCode(): string {
    return 'ORDER_EDIT_IN_PROGRESS';
  }
}
