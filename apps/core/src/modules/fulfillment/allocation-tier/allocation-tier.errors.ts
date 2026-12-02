import { ConflictError } from '@app/shared';

/** 순위를 바꿀 수 없는 항목이 들어 있다 — 배정 제외, 셀메이트에 넘긴 주문, 입점사 상자 */
export class AllocationTierBlockedError extends ConflictError {
  constructor(reason: 'allocation_excluded' | 'handed_over' | 'supplier_box', itemIds: readonly string[]) {
    super(`Allocation tier cannot be changed (${reason}): ${itemIds.join(', ')}`);
  }

  getErrorCode(): string {
    return 'ALLOCATION_TIER_BLOCKED';
  }
}

/** 미리 본 뒤 재고·주문·순위가 바뀌었다 — 다시 미리 봐야 한다 */
export class AllocationTierPreviewStaleError extends ConflictError {
  constructor() {
    super('미리 본 뒤 재고나 주문이 바뀌었습니다. 다시 미리 보고 적용해 주세요');
  }

  getErrorCode(): string {
    return 'ALLOCATION_TIER_PREVIEW_STALE';
  }
}
