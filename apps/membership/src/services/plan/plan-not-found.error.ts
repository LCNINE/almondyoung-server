import { NotFoundError } from '@app/shared';

/** 플랜이 없다. 정기결제가 이 타입으로 실패 원인을 `PLAN_NOT_FOUND` 로 분류한다. */
export class PlanNotFoundError extends NotFoundError {
  constructor() {
    super('플랜을 찾을 수 없습니다.');
  }
}
