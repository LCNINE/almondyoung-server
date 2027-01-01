import { ConflictError } from '@app/shared';

/**
 * 활성 구독이 있는 회원에게 새로 지급하려 했다.
 *
 * 내부 지급 라우트가 이 타입으로 «이미 지급됨» 과 다른 실패를 가른다. 문구의 «이미 활성» 은
 * admin-web 이 안내를 고를 때 읽으므로 바꾸려면 그쪽도 함께 고친다.
 */
export class ActiveEntitlementExistsError extends ConflictError {
  constructor() {
    super('이미 활성 구독이 있습니다. 기간 조정 기능을 사용하세요.');
  }
}
