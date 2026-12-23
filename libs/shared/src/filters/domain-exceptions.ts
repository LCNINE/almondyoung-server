import { HttpStatus } from '@nestjs/common';
import { ApplicationException } from './application.exception';

/** 수기 주문 중복 안내에 필요한 값만 오류 응답으로 내보낸다. */
export interface ManualOrderConflictDetails {
  manualOrderConflict: {
    orderNo: string;
    vendorName: string | null;
    round: number | null;
    createdByName: string | null;
    createdAt: string;
  };
}

/** 같은 재고 변경이 방금 있었다는 거절에 싣는 기록. */
export interface RecentSameStockChange {
  eventId: string;
  skuId: string;
  quantity: number;
  occurredAt: string;
}

export interface RecentSameStockChangeDetails {
  recentSameStockChanges: RecentSameStockChange[];
}

export class NotFoundError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'NOT_FOUND';
  }

  getHttpStatus(): number {
    return HttpStatus.NOT_FOUND;
  }
}

export class BadRequestError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'BAD_REQUEST';
  }

  getHttpStatus(): number {
    return HttpStatus.BAD_REQUEST;
  }
}

export class ConflictError extends ApplicationException {
  constructor(message: string, details?: ManualOrderConflictDetails | RecentSameStockChangeDetails) {
    super(message, details);
  }

  getErrorCode(): string {
    return 'CONFLICT';
  }

  getHttpStatus(): number {
    return HttpStatus.CONFLICT;
  }
}

/** 횟수 제한에 걸린 요청 — 잠시 뒤 다시 하면 된다. */
export class TooManyRequestsError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'TOO_MANY_REQUESTS';
  }

  getHttpStatus(): number {
    return HttpStatus.TOO_MANY_REQUESTS;
  }
}

/** 외부 시스템(GA4 등) 조회 실패 — 우리 잘못이 아니라 502 로 구분한다. */
export class UpstreamUnavailableError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'UPSTREAM_UNAVAILABLE';
  }

  getHttpStatus(): number {
    return HttpStatus.BAD_GATEWAY;
  }
}

/** 기능이 설정 누락으로 통째로 꺼져 있음 (API 키 미설정 등) — 재시도해도 소용없다. */
export class ServiceUnavailableError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'SERVICE_UNAVAILABLE';
  }

  getHttpStatus(): number {
    return HttpStatus.SERVICE_UNAVAILABLE;
  }
}

export class UnauthorizedError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'UNAUTHORIZED';
  }

  getHttpStatus(): number {
    return HttpStatus.UNAUTHORIZED;
  }
}

export class ForbiddenError extends ApplicationException {
  constructor(message: string) {
    super(message);
  }

  getErrorCode(): string {
    return 'FORBIDDEN';
  }

  getHttpStatus(): number {
    return HttpStatus.FORBIDDEN;
  }
}
