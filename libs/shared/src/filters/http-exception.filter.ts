import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { ApplicationException } from './application.exception';
import {
  ConflictError,
  type ManualOrderConflictDetails,
  type RecentSameStockChange,
  type RecentSameStockChangeDetails,
} from './domain-exceptions';

interface ErrorResponse {
  code?: string;
  error?: string;
  message?: string | string[];
  errors?: unknown;
  details?: unknown;
  requiredPermissions?: unknown;
  rejectionRecorded?: unknown;
  scannedSkuName?: unknown;
}

type PreparationDetails = { reasonCode: string; recovery: 'retry_preparation' | 'review_batch' };

interface LineBoxRef {
  shipmentId: string;
  status: string;
  batchId: string | null;
  hasActiveWaybill: boolean;
}

interface LineBoxNotDraftDetails {
  fulfillmentOrderId: string | null;
  boxes: LineBoxRef[];
}

/** 도메인 오류의 세부 응답은 이 한 형상만 허용한다. 원본 객체의 추가 키는 복사하지 않는다. */
function manualOrderConflictDetails(candidate: unknown): ManualOrderConflictDetails | undefined {
  if (typeof candidate !== 'object' || candidate === null || !('manualOrderConflict' in candidate)) return undefined;

  const conflict = candidate.manualOrderConflict;
  if (typeof conflict !== 'object' || conflict === null) return undefined;

  const { orderNo, vendorName, round, createdByName, createdAt } = conflict as Record<string, unknown>;
  if (
    typeof orderNo !== 'string' ||
    (vendorName !== null && typeof vendorName !== 'string') ||
    (round !== null && (typeof round !== 'number' || !Number.isInteger(round))) ||
    (createdByName !== null && typeof createdByName !== 'string') ||
    typeof createdAt !== 'string'
  ) {
    return undefined;
  }

  const safeName =
    createdByName && !createdByName.includes('@') && !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(createdByName)
      ? createdByName
      : null;

  return { manualOrderConflict: { orderNo, vendorName, round, createdByName: safeName, createdAt } };
}

// 판매주문 라인 구성 수정(#1063)을 막은 박스 — 화면이 박스·배치 링크를 만든다. 모양이 하나라도 어긋나면 통째로 버린다
function lineBoxNotDraftDetails(candidate: unknown): LineBoxNotDraftDetails | undefined {
  if (typeof candidate !== 'object' || candidate === null) return undefined;
  const fulfillmentOrderId = 'fulfillmentOrderId' in candidate ? candidate.fulfillmentOrderId : undefined;
  if (fulfillmentOrderId !== null && typeof fulfillmentOrderId !== 'string') return undefined;
  const rawBoxes: unknown = 'boxes' in candidate ? candidate.boxes : undefined;
  if (!Array.isArray(rawBoxes)) return undefined;
  // Array.isArray 는 any[] 로 좁히므로 unknown[] 에 받아 typeof 가드 전까지 unknown 으로 둔다
  const rawList: unknown[] = rawBoxes;
  const boxes: LineBoxRef[] = [];
  for (const raw of rawList) {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const shipmentId = 'shipmentId' in raw ? raw.shipmentId : undefined;
    const status = 'status' in raw ? raw.status : undefined;
    const batchId = 'batchId' in raw ? raw.batchId : undefined;
    const hasActiveWaybill = 'hasActiveWaybill' in raw ? raw.hasActiveWaybill : undefined;
    if (typeof shipmentId !== 'string' || typeof status !== 'string') return undefined;
    if (batchId !== null && typeof batchId !== 'string') return undefined;
    if (typeof hasActiveWaybill !== 'boolean') return undefined;
    boxes.push({ shipmentId, status, batchId, hasActiveWaybill });
  }
  return { fulfillmentOrderId, boxes };
}

function recentSameStockChangeDetails(candidate: unknown): RecentSameStockChangeDetails | undefined {
  if (typeof candidate !== 'object' || candidate === null || !('recentSameStockChanges' in candidate)) return undefined;
  if (!Array.isArray(candidate.recentSameStockChanges)) return undefined;

  const rows: unknown[] = candidate.recentSameStockChanges;
  const recentSameStockChanges: RecentSameStockChange[] = [];

  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return undefined;

    const eventId = 'eventId' in row ? row.eventId : undefined;
    const skuId = 'skuId' in row ? row.skuId : undefined;
    const quantity = 'quantity' in row ? row.quantity : undefined;
    const occurredAt = 'occurredAt' in row ? row.occurredAt : undefined;

    if (typeof eventId !== 'string' || typeof skuId !== 'string') return undefined;
    if (typeof quantity !== 'number' || typeof occurredAt !== 'string') return undefined;

    recentSameStockChanges.push({ eventId, skuId, quantity, occurredAt });
  }

  return { recentSameStockChanges };
}

/** Postgres 교착 감지 — 한쪽 트랜잭션이 끊긴다 */
const DEADLOCK_DETECTED = '40P01';

function codeOf(value: unknown): unknown {
  return typeof value === 'object' && value !== null && 'code' in value ? value.code : undefined;
}

/** `cause` 사슬을 따라가는 깊이의 상한 — 서비스가 드라이버 오류를 몇 겹 감싸도 찾되, 순환이 있어도 멈춘다 */
const MAX_CAUSE_DEPTH = 5;

/**
 * 드라이버의 교착 오류면 그 드라이버 메시지를, 아니면 undefined. 쿼리 빌더(drizzle)는 드라이버 오류를 `cause` 로 감싸고,
 * 서비스가 다시 감싸기도 한다 — 오류 자신과 `cause` 사슬을 `MAX_CAUSE_DEPTH` 단계까지 본다.
 */
function deadlockMessageOf(exception: unknown): string | undefined {
  let current: unknown = exception;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth++) {
    if (!(current instanceof Error)) return undefined;
    if (codeOf(current) === DEADLOCK_DETECTED) return current.message;
    current = current.cause;
  }
  return undefined;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const requestPath = request.url.split('?')[0];

    let status = 500;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let message = '서버 오류가 발생했습니다';
    let devMessage: string | undefined;
    // 검증 실패 상세 (zod issues 등). 이게 응답에서 빠져 있어서
    // "Invalid pricing rules structure" 만 보이고 어느 룰이 문제인지 알 수 없었다.
    let errors: unknown;
    let details:
      | PreparationDetails
      | LineBoxNotDraftDetails
      | ManualOrderConflictDetails
      | RecentSameStockChangeDetails
      | undefined;
    // 권한 거부(403)가 어떤 권한이 필요한지 알려 주면 화면이 그 이름으로 안내한다. 문자열 목록만 통과시킨다.
    let requiredPermissions: string[] | undefined;
    // 거절을 관리자 화면에 남겼다는 표시 — 현장 앱이 «관리자에게 알려 주세요» 대신 그 사실을 말한다.
    let rejectionRecorded = false;
    // 출고 검수에서 상자에 없는 상품을 찍었을 때 그 상품 이름 — 현장 앱이 무엇을 잘못 집었는지 보인다.
    let scannedSkuName: string | undefined;

    // 1. Custom ApplicationException 처리
    if (exception instanceof ApplicationException) {
      status = exception.getHttpStatus();
      errorCode = exception.getErrorCode();
      message = exception.message;
      if (errorCode === 'RECENT_SAME_STOCK_CHANGE') {
        details = recentSameStockChangeDetails(exception.details);
      } else if (exception instanceof ConflictError) {
        details = manualOrderConflictDetails(exception.details);
      }
      devMessage = `${exception.name}: ${exception.message} - ${request.method} ${requestPath}`;
    }
    // 2. NestJS HttpException 처리
    else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const errorResponse = exception.getResponse() as ErrorResponse;
      errorCode = this.getErrorCode(status, errorResponse);
      message = this.getErrorMessage(errorResponse);
      errors = errorResponse?.errors;
      const candidate = errorResponse?.details;
      if (
        status === 409 &&
        errorCode === 'SIMPLE_OUTBOUND_PLAN_INVALIDATED' &&
        typeof candidate === 'object' &&
        candidate !== null &&
        'reasonCode' in candidate &&
        typeof candidate.reasonCode === 'string' &&
        [
          'SOURCE_STOCK_CHANGED',
          'PLAN_IDENTITY_CHANGED',
          'PLAN_NOT_DRAFT',
          'SHIPMENT_SNAPSHOT_CHANGED',
          'ALLOCATION_INVALID',
          'ELIGIBILITY_CHANGED',
          'SOURCE_INSUFFICIENT',
          'ACTIVE_WORK_REQUIRES_REVIEW',
          'REPLAN_LIMIT_REACHED',
          'BATCH_NOT_STARTED',
        ].includes(candidate.reasonCode) &&
        'recovery' in candidate &&
        (candidate.recovery === 'retry_preparation' || candidate.recovery === 'review_batch')
      ) {
        details = { reasonCode: candidate.reasonCode, recovery: candidate.recovery };
      } else if (status === 409 && errorCode === 'LINE_BOX_NOT_DRAFT') {
        details = lineBoxNotDraftDetails(candidate);
      }
      const required = errorResponse?.requiredPermissions;
      if (
        status === 403 &&
        Array.isArray(required) &&
        required.every((key): key is string => typeof key === 'string')
      ) {
        requiredPermissions = required;
      }
      rejectionRecorded = status === 409 && errorResponse?.rejectionRecorded === true;
      if (
        status === 409 &&
        errorCode === 'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT' &&
        typeof errorResponse?.scannedSkuName === 'string'
      ) {
        scannedSkuName = errorResponse.scannedSkuName;
      }
      devMessage = `${exception.message} - ${request.method} ${requestPath}`;
    }
    // 3. 교착(40P01)으로 끊긴 요청 — 다시 시도하면 되는 요청이다. 어느 자리에서 끊길지는 Postgres 가 고르므로
    //    명령마다 잡지 않고 여기서 한 번에 409 로 답한다(ConflictError 와 같은 모양). 결함이 아니라 경합이라 warn 한 줄
    else if (deadlockMessageOf(exception) !== undefined) {
      status = 409;
      errorCode = 'DEADLOCK_RETRY';
      message = '잠시 뒤 다시 시도해 주세요';
      const driverMessage = deadlockMessageOf(exception);
      this.logger.warn(`교착으로 끊긴 요청 ${request.method} ${requestPath}: ${driverMessage}`);
      devMessage = `Deadlock: ${driverMessage} - ${request.method} ${requestPath}`;
    }
    // 4. 일반 Error 처리
    else if (exception instanceof Error) {
      console.error('Unhandled error:', exception);
      message = process.env.NODE_ENV === 'production' ? '서버 오류가 발생했습니다' : exception.message;
      devMessage = `${exception.name}: ${exception.message} - ${request.method} ${requestPath}`;
    }
    // 5. 알 수 없는 에러
    else {
      console.error('Unknown error:', exception);
      devMessage = `Unknown error: ${JSON.stringify(exception)} - ${request.method} ${requestPath}`;
    }

    // 통일된 응답 형식
    const errorObject = {
      success: false,
      error: errorCode,
      code: errorCode,
      message: message,
      ...(errors !== undefined && { errors }),
      ...(details !== undefined && { details }),
      ...(requiredPermissions !== undefined && { requiredPermissions }),
      ...(rejectionRecorded && { rejectionRecorded }),
      ...(scannedSkuName !== undefined && { scannedSkuName }),
      ...(process.env.NODE_ENV !== 'production' &&
        devMessage && {
          devMessage: devMessage,
        }),
    };

    // 개발 환경에서 스택 트레이스 추가
    if (process.env.NODE_ENV !== 'production' && exception instanceof Error && exception.stack) {
      errorObject['stack'] = exception.stack;
    }

    return response.status(status).send(errorObject);
  }

  private getErrorCode(status: number, errorResponse: ErrorResponse): string {
    if (errorResponse?.code) return errorResponse.code;
    if (errorResponse?.error) {
      return errorResponse.error;
    }

    const errorCodes: Record<number, string> = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      422: 'UNPROCESSABLE_ENTITY',
      429: 'TOO_MANY_REQUESTS',
      500: 'INTERNAL_SERVER_ERROR',
    };

    return errorCodes[status] || `ERROR_${status}`;
  }

  private getErrorMessage(errorResponse: ErrorResponse): string {
    if (typeof errorResponse === 'string') {
      return errorResponse;
    }

    if (errorResponse?.message) {
      return Array.isArray(errorResponse.message) ? errorResponse.message[0] : errorResponse.message;
    }

    return '서버 오류가 발생했습니다';
  }
}
