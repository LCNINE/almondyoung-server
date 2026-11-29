import { ConflictError } from '@app/shared';

/**
 * 옛 우선할당 라우트 셋과 예약 행 해제 라우트가 답하는 409. 그 의도는 이제 주문 순위(우선·후순위·보류)로 말한다 —
 * 예약을 «풀어도» 배정 함수가 곧바로 다시 주기 때문이다. 라우트 자체는 3단계(contract)가 지운다.
 */
export class StockPriorityReplacedError extends ConflictError {
  constructor() {
    super('우선할당과 예약 해제는 주문 순위로 바뀌었습니다. 화면을 새로 고쳐 주세요.');
  }

  getErrorCode(): string {
    return 'STOCK_PRIORITY_REPLACED';
  }
}
