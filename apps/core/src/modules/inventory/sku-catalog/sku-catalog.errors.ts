import { HttpStatus } from '@nestjs/common';
import { ApplicationException, ConflictError } from '@app/shared';

/** physical·consignment SKU 에 배송 프로필이 없다. 전역 필터가 코드를 응답 `error` 로 내보낸다. */
export class SkuDeliveryProfileRequiredError extends ApplicationException {
  getErrorCode(): string {
    return 'SKU_DELIVERY_PROFILE_REQUIRED';
  }
  getHttpStatus(): number {
    return HttpStatus.BAD_REQUEST;
  }
}

/** 존재하지 않는 배송 프로필 id. 검사하지 않으면 FK 위반이 500 으로 샌다. */
export class SkuDeliveryProfileNotFoundError extends ApplicationException {
  getErrorCode(): string {
    return 'SKU_DELIVERY_PROFILE_NOT_FOUND';
  }
  getHttpStatus(): number {
    return HttpStatus.BAD_REQUEST;
  }
}

/** drop_shipped SKU 에 직배 공급사 연결이 정확히 하나가 아니다(K3 §4.2). 주문이 오면 이 연결로 입점사를 정한다. */
export class SkuDirectSupplierRequiredError extends ApplicationException {
  getErrorCode(): string {
    return 'SKU_DIRECT_SUPPLIER_REQUIRED';
  }
  getHttpStatus(): number {
    return HttpStatus.BAD_REQUEST;
  }
}

/** 존재하지 않는 공급사 id. 검사하지 않으면 FK 위반이 500 으로 샌다. */
export class SkuSupplierNotFoundError extends ApplicationException {
  getErrorCode(): string {
    return 'SKU_SUPPLIER_NOT_FOUND';
  }
  getHttpStatus(): number {
    return HttpStatus.BAD_REQUEST;
  }
}

export interface SkuNameDuplicate {
  name: string;
  skuIds: string[];
}

export class SkuNameTakenError extends ConflictError {
  constructor(readonly duplicates: SkuNameDuplicate[]) {
    const others = duplicates.length > 1 ? ` 외 ${duplicates.length - 1}개` : '';

    super(`이미 같은 이름의 재고가 있어요: ${duplicates[0]?.name ?? ''}${others}`);
  }

  getErrorCode(): string {
    return 'SKU_NAME_TAKEN';
  }
}

export class SkuNameRepeatedError extends ConflictError {
  constructor(name: string) {
    super(`새로 만들 재고에 같은 이름이 두 번 있어요: ${name}`);
  }

  getErrorCode(): string {
    return 'SKU_NAME_REPEATED';
  }
}

export class SkuIdTakenError extends ConflictError {
  constructor() {
    super('이 번호의 재고는 이미 다른 곳에서 쓰고 있어요. 새로 만들어 주세요.');
  }

  getErrorCode(): string {
    return 'SKU_ID_TAKEN';
  }
}

export class SkuCreationBusyError extends ConflictError {
  constructor() {
    super('다른 재고를 만드는 중이라 이번에는 만들지 않았어요. 잠시 뒤 다시 눌러 주세요.');
  }

  getErrorCode(): string {
    return 'SKU_CREATION_BUSY';
  }
}
