import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { CoupangBaseClient } from './coupang-base.client.service';
import {
  CoupangUpdateStockResponse,
  CoupangVendorItemStock,
  CoupangVendorItemStockSchema,
} from '../../../zods/coupang';

const VENDOR_ITEMS_PATH = '/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items';

/**
 * 쿠팡 상품/재고 클라이언트
 *
 * 상품 정보 및 재고 관리 도메인 API를 담당합니다.
 *
 * @author Channel Adapter Team
 * @version 2.0.0
 */
@Injectable()
export class CoupangProductClient extends CoupangBaseClient {
  constructor(http: HttpService) {
    super(http);
  }

  /**
   * 옵션(vendorItemId)의 재고 수량을 바꾼다.
   *
   * 제한기가 멈춰 있으면 기다리지 않고 `CoupangPausedError` 를 던진다 — 부르는 쪽이 DB 잠금을 쥐고 있다.
   * HTTP 오류는 `status` 를 지키려고 감싸지 않는다(`isCoupangUnavailable` 이 읽는다).
   */
  async updateStock(vendorItemId: string, quantity: number): Promise<void> {
    // 수량은 주소에 싣는다 — 본문이 없다.
    const response = await this.send<CoupangUpdateStockResponse>(
      'PUT',
      `${VENDOR_ITEMS_PATH}/${vendorItemId}/quantities/${quantity}`,
      { waitWhilePaused: false },
    );
    assertSuccess(response);
    this.logger.log(`쿠팡 재고 변경: ${vendorItemId} -> ${quantity}`);
  }

  /** 옵션의 지금 재고·판매가·판매 여부. */
  async getStock(vendorItemId: string): Promise<CoupangVendorItemStock> {
    const response = await this.send<{ code?: unknown; message?: unknown; data?: unknown }>(
      'GET',
      `${VENDOR_ITEMS_PATH}/${vendorItemId}/inventories`,
    );
    assertSuccess(response);
    return CoupangVendorItemStockSchema.parse(response.data);
  }
}

/** 쿠팡은 HTTP 200 에 거절을 실어 보낸다. `status: 200` 이라 장애로 읽히지 않는다. */
function assertSuccess(response: { code?: unknown; message?: unknown }): void {
  if (response.code === 'SUCCESS') return;
  throw Object.assign(new Error(`쿠팡 거절: ${String(response.code)} — ${String(response.message)}`), { status: 200 });
}
