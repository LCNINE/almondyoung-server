import { Injectable, BadRequestException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { NaverApiClient } from './naver-api.client';

// TODO: 추후 naver-api.types.ts 파일로 이동할 타입
import {
  ExchangeRedeliveryBody,
  HoldExchangeBody,
  HoldReturnBody,
  RejectExchangeBody,
  RejectReturnBody,
  RequestCancelBody,
  RequestReturnBody,
  // 🎯 Zod 스키마들 import
  ExchangeRedeliveryBodySchema,
  HoldExchangeBodySchema,
  RejectExchangeBodySchema,
  HoldReturnBodySchema,
  RejectReturnBodySchema,
  RequestReturnBodySchema,
  RequestCancelBodySchema,
} from '../../../zods/naver/naver.claim.zod';
import { formatZodIssues } from '../../../shared/utils';
import { NaverAuthService } from './naver-auth.client';

// TODO: 추후 naver-api.types.ts 파일로 이동할 공통 응답 타입
interface FailProductOrderInfo {
  productOrderId: string;
  code: string;
  message: string;
}
interface ClaimProcessResponseData {
  successProductOrderIds: string[];
  failProductOrderInfos: FailProductOrderInfo[];
}
export interface NaverClaimProcessResponse {
  timestamp: string;
  traceId: string;
  data: ClaimProcessResponseData;
}
// (타입 정의 끝)

@Injectable()
export class NaverClaimClient extends NaverApiClient {
  constructor(http: HttpService, authService: NaverAuthService) {
    super(http, authService, NaverClaimClient.name);
  }

  // =================================================================
  // == 교환 (Exchange)
  // =================================================================

  /**
   * 1건의 상품 주문에 대한 교환을 수거 완료 처리합니다.
   * @param productOrderId 상품 주문 번호
   * @returns API 응답 데이터
   */
  async approveExchangeCollection(productOrderId: string): Promise<NaverClaimProcessResponse> {
    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/exchange/collect/approve`,
      { body: {} },
    );
  }

  /**
   * 1건의 상품 주문 교환 승인 건을 재배송 처리합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 재배송 정보
   * @returns API 응답 데이터
   */
  async dispatchExchangeRedelivery(
    productOrderId: string,
    body: ExchangeRedeliveryBody,
  ): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = ExchangeRedeliveryBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 교환 재배송 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '교환 재배송 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/exchange/dispatch`,
      { body: parsedBody.data },
    );
  }

  /**
   * 1건의 상품 주문에 대한 교환을 보류합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 교환 보류 사유 정보
   * @returns API 응답 데이터
   */
  async holdExchange(productOrderId: string, body: HoldExchangeBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = HoldExchangeBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 교환 보류 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '교환 보류 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/exchange/holdback`,
      { body: parsedBody.data },
    );
  }
  /**
   * 1건의 상품 주문에 대한 교환 보류를 해제합니다.
   * @param productOrderId 상품 주문 번호
   * @returns API 응답 데이터
   */
  async releaseExchangeHold(productOrderId: string): Promise<NaverClaimProcessResponse> {
    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/exchange/holdback/release`,
      { body: {} },
    );
  }
  /**
   * 1건의 상품 주문에 대한 교환 요청을 거부(철회)합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 교환 거부 사유
   * @returns API 응답 데이터
   */
  async rejectExchange(productOrderId: string, body: RejectExchangeBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = RejectExchangeBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 교환 거부 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '교환 거부 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/exchange/reject`,
      { body: parsedBody.data },
    );
  }

  // =================================================================
  // == 반품 (Return)
  // =================================================================
  /**
   * 1건의 상품 주문에 대한 반품 요청을 승인합니다.
   * @param productOrderId 상품 주문 번호
   * @returns API 응답 데이터
   */
  async approveReturn(productOrderId: string): Promise<NaverClaimProcessResponse> {
    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/return/approve`,
      { body: {} },
    );
  }

  /**
   * 1건의 상품 주문에 대한 반품을 보류합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 반품 보류 사유 정보
   * @returns API 응답 데이터
   */
  async holdReturn(productOrderId: string, body: HoldReturnBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = HoldReturnBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 반품 보류 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '반품 보류 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/return/holdback`,
      { body: parsedBody.data },
    );
  }
  /**
   * 1건의 상품 주문에 대한 반품 보류를 해제합니다.
   * @param productOrderId 상품 주문 번호
   * @returns API 응답 데이터
   */
  async releaseReturnHold(productOrderId: string): Promise<NaverClaimProcessResponse> {
    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/return/holdback/release`,
      { body: {} },
    );
  }
  /**
   * 1건의 상품 주문에 대한 반품 요청을 거부(철회)합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 반품 거부 사유
   * @returns API 응답 데이터
   */
  async rejectReturn(productOrderId: string, body: RejectReturnBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = RejectReturnBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 반품 거부 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '반품 거부 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/return/reject`,
      { body: parsedBody.data },
    );
  }

  /**
   * 1건의 상품 주문에 대해 반품 요청합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 반품 요청 정보
   * @returns API 응답 데이터
   */
  async requestReturn(productOrderId: string, body: RequestReturnBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = RequestReturnBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 반품 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '반품 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/return/request`,
      { body: parsedBody.data },
    );
  }

  // =================================================================
  // == 취소 (Cancel)
  // =================================================================
  /**
   * 1건의 상품 주문에 대한 취소 요청을 승인합니다.
   * @param productOrderId 상품 주문 번호
   * @returns API 응답 데이터
   */
  async approveCancel(productOrderId: string): Promise<NaverClaimProcessResponse> {
    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/cancel/approve`,
      { body: {} },
    );
  }
  /**
   * 1건의 상품 주문을 취소 요청합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 취소 요청 정보
   * @returns API 응답 데이터
   */
  async requestCancel(productOrderId: string, body: RequestCancelBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = RequestCancelBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 취소 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '취소 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/claim/cancel/request`,
      { body: parsedBody.data },
    );
  }
}
