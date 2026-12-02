import { BadRequestError, ConflictError } from '@app/shared';

/** 기록하려는 번호가 지금 그 상자의 알릴 번호가 아니다 — 다시 불러온 뒤 기록해야 한다 */
export class ConsignmentHandoverStaleError extends ConflictError {
  constructor(staleCount: number) {
    super(`알릴 번호가 바뀐 상자가 ${staleCount}개 있습니다. 다시 불러온 뒤 기록해 주세요`);
  }

  getErrorCode(): string {
    return 'HANDOVER_NUMBER_STALE';
  }
}

export class ConsignmentHandoverEmptyError extends BadRequestError {
  constructor() {
    super('기록할 번호가 없습니다');
  }

  getErrorCode(): string {
    return 'HANDOVER_EMPTY';
  }
}
