import { Injectable, BadRequestException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { z } from 'zod';
import { NaverApiClient } from './naver-api.client';

// TODO: 추후 naver-api.types.ts 파일로 이동할 타입
import {
  ChangeHopeDeliveryBody,
  DelayDispatchBody,
  DispatchProductOrder,
  NaverConfirmOrdersResponse,
  NaverLastChangedStatusResponse,
  NaverProductOrderPageResponse,
  NaverProductOrderDetailsResponse,
  NaverProductOrderIdsResponse,
  QueryProductOrdersParams,
  // Zod 스키마들
  DelayDispatchBodySchema,
  ChangeHopeDeliveryBodySchema,
  DispatchProductOrderSchema,
} from '../../../zods/naver/naver.order.zod';
import { NaverAuthService } from './naver-auth.client';
import { formatZodIssues } from '../../../shared/utils';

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
export class NaverOrderClient extends NaverApiClient {
  constructor(http: HttpService, authService: NaverAuthService) {
    super(http, authService, NaverOrderClient.name);
  }

  // =================================================================
  // == 발주 / 발송 처리 (Order / Dispatch)
  // =================================================================

  /**
   * 단수 또는 복수 개 상품 주문의 발주를 확인 처리합니다. 한 번에 최대 30개.
   * @param productOrderIds 발주 확인할 상품 주문 번호 배열
   * @returns API 응답 데이터
   */
  async confirmOrders(productOrderIds: string[]): Promise<NaverConfirmOrdersResponse> {
    return this.send<NaverConfirmOrdersResponse>('POST', '/pay-order/seller/product-orders/confirm', {
      body: { productOrderIds },
    });
  }
  /**
   * 단수 또는 복수 개 상품 주문을 발송 처리합니다.
   * @param dispatchProductOrders 발송 처리할 주문 정보 배열
   * @returns API 응답 데이터
   */
  async dispatchOrders(dispatchProductOrders: DispatchProductOrder[]): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가 (배열 요소별 검증)
    const parsedOrders = z.array(DispatchProductOrderSchema).safeParse(dispatchProductOrders);
    if (!parsedOrders.success) {
      const flattenedErrors = parsedOrders.error.flatten();
      this.logger.error('❌ 발송 처리 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '발송 처리 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedOrders.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>('POST', '/pay-order/seller/product-orders/dispatch', {
      body: { dispatchProductOrders: parsedOrders.data },
    });
  }
  /**
   * 특정 상품 주문을 발송 지연 처리합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 발송 지연 사유 정보
   * @returns API 응답 데이터
   */
  async delayDispatch(productOrderId: string, body: DelayDispatchBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = DelayDispatchBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 발송 지연 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '발송 지연 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>('POST', `/pay-order/seller/product-orders/${productOrderId}/delay`, {
      body: parsedBody.data,
    });
  }
  /**
   * 배송 희망일 정보를 변경 처리합니다.
   * @param productOrderId 상품 주문 번호
   * @param body 배송 희망일 변경 정보
   * @returns API 응답 데이터
   */
  async changeHopeDelivery(productOrderId: string, body: ChangeHopeDeliveryBody): Promise<NaverClaimProcessResponse> {
    // 🎯 Zod 검증 추가
    const parsedBody = ChangeHopeDeliveryBodySchema.safeParse(body);
    if (!parsedBody.success) {
      const flattenedErrors = parsedBody.error.flatten();
      this.logger.error('❌ 배송 희망일 변경 요청 파라미터 검증 실패:', flattenedErrors);
      throw new BadRequestException({
        message: '배송 희망일 변경 요청 입력값 유효성 검사에 실패했습니다.',
        errors: flattenedErrors.fieldErrors,
        issues: formatZodIssues(parsedBody.error.issues),
      });
    }

    return this.send<NaverClaimProcessResponse>(
      'POST',
      `/pay-order/seller/product-orders/${productOrderId}/hope-delivery/change`,
      { body: parsedBody.data },
    );
  }

  // =================================================================
  // == 주문 조회 (Order Lookup)
  // =================================================================

  /**
   * 지정한 창에서 변경된 상품 주문을 조회한다.
   *
   * `lastChangedTo` 를 생략하면 네이버가 **`lastChangedFrom` + 24시간**을 자동 적용한다.
   * 즉 24시간은 "허용 과거" 가 아니라 **한 번에 볼 수 있는 창의 길이**다.
   *
   * 응답은 `limitCount` (최대·기본 300) 에서 잘리고, 남은 항목이 있으면 `data.more` 가 실린다.
   * 이어받으려면 `more.moreFrom` 을 새 `lastChangedFrom` 으로, `more.moreSequence` 를
   * `moreSequence` 로 **함께** 넘겨야 같은 일시의 항목이 중복되지 않는다.
   */
  async getLastChangedStatuses(params: {
    lastChangedFrom: string;
    lastChangedTo?: string;
    moreSequence?: string;
  }): Promise<NaverLastChangedStatusResponse> {
    return this.send<NaverLastChangedStatusResponse>('GET', '/pay-order/seller/product-orders/last-changed-statuses', {
      params: {
        lastChangedFrom: params.lastChangedFrom,
        ...(params.lastChangedTo ? { lastChangedTo: params.lastChangedTo } : {}),
        ...(params.moreSequence ? { moreSequence: params.moreSequence } : {}),
        limitCount: 300,
      },
    });
  }
  /**
   * 상품 주문 번호 목록으로 상세 주문 내역을 조회합니다.
   * @param productOrderIds 조회할 상품 주문 번호 배열
   * @returns API 응답 데이터
   */
  async getOrderDetails(productOrderIds: string[]): Promise<NaverProductOrderDetailsResponse> {
    return this.send<NaverProductOrderDetailsResponse>('POST', '/pay-order/seller/product-orders/query', {
      // 🔴 상품주문 하나 안의 일부 수량 클레임(2024-10-10~)은 이 플래그로 조회해야 `currentClaim` 에 온다.
      // 빠지면 일부 수량 취소를 못 보고 원래 수량 그대로 출고한다 (discussions/1773).
      body: { productOrderIds, quantityClaimCompatibility: true },
    });
  }
  /**
   * 조건에 맞는 상품 주문에 대한 상세 내역을 조회합니다.
   * @param params 조회 조건을 담은 객체
   * @returns API 응답 데이터
   */
  async queryProductOrders(params: QueryProductOrdersParams): Promise<NaverProductOrderPageResponse> {
    return this.send<NaverProductOrderPageResponse>('GET', '/pay-order/seller/product-orders', {
      // `getOrderDetails` 와 같은 이유로 수량 클레임 호환 조회를 강제한다.
      params: { ...params, quantityClaimCompatibility: true },
    });
  }

  /**
   * 주문 번호(orderId)에 속한 모든 상품 주문 번호(productOrderId) 목록을 조회합니다.
   * @param orderId 조회할 주문 번호
   * @returns API 응답 데이터
   */
  async getProductOrderIdsByOrderId(orderId: string): Promise<NaverProductOrderIdsResponse> {
    return this.send<NaverProductOrderIdsResponse>('GET', `/pay-order/seller/orders/${orderId}/product-order-ids`);
  }
}
