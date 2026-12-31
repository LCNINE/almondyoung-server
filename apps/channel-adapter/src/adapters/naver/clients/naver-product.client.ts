import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { NaverApiClient } from './naver-api.client';
import {
  NaverOriginProduct,
  NaverOriginProductResponseSchema,
  NaverProductSearchResponseSchema,
  NaverProductStockResponseSchema,
} from '../../../zods/naver/naver.product.zod';
import { NaverAuthService } from './naver-auth.client';

export interface NaverOptionStock {
  id: number;
  stockQuantity: number;
  usable: boolean;
}

/** 쓰기는 재고만 바꾼다 — 판매가·할인·옵션가·`useStockManagement` 는 어느 본문에도 싣지 않는다. */
@Injectable()
export class NaverProductClient extends NaverApiClient {
  constructor(http: HttpService, authService: NaverAuthService) {
    super(http, authService, NaverProductClient.name);
  }

  async getOriginProduct(originProductNo: string): Promise<NaverOriginProduct> {
    const response = await this.send<unknown>('GET', `/products/origin-products/${originProductNo}`, { version: 'v2' });
    return NaverOriginProductResponseSchema.parse(response).originProduct;
  }

  async isChannelProductOf(channelProductNo: string, originProductNo: string): Promise<boolean> {
    const response = await this.send<unknown>('POST', '/products/search', {
      body: {
        searchKeywordType: 'CHANNEL_PRODUCT_NO',
        channelProductNos: [Number(channelProductNo)],
        page: 1,
        size: 50,
        orderType: 'NO',
      },
    });
    return NaverProductSearchResponseSchema.parse(response).contents.some((content) =>
      content.channelProducts.some(
        (product) =>
          String(product.channelProductNo) === channelProductNo && String(product.originProductNo) === originProductNo,
      ),
    );
  }

  async updateOptionStock(
    originProductNo: string,
    options: { optionCombinations?: NaverOptionStock[]; optionStandards?: NaverOptionStock[] },
  ): Promise<void> {
    // 조회한 옵션 객체를 그대로 넘겨도 옵션가가 따라가지 않게 세 칸만 옮긴다.
    const stockOnly = (list: NaverOptionStock[] | undefined) =>
      list?.length ? list.map(({ id, stockQuantity, usable }) => ({ id, stockQuantity, usable })) : undefined;
    const optionCombinations = stockOnly(options.optionCombinations);
    const optionStandards = stockOnly(options.optionStandards);

    await this.send('PUT', `/products/origin-products/${originProductNo}/option-stock`, {
      body: {
        optionInfo: {
          ...(optionCombinations && { optionCombinations }),
          ...(optionStandards && { optionStandards }),
        },
      },
    });
  }

  async updateProductStock(originProductNo: string, stockQuantity: number): Promise<void> {
    const response = await this.send<unknown>('PATCH', '/products/origin-products/multi-update', {
      body: {
        multiProductUpdateRequestVos: [
          { originProductNo: Number(originProductNo), multiUpdateTypes: ['STOCK'], stockQuantity },
        ],
      },
    });
    // 200 이어도 거절일 수 있다 — 확인하지 않으면 안 바뀐 수량이 «보냈다»로 남는다.
    if (!NaverProductStockResponseSchema.safeParse(response).success) {
      throw new Error(
        `네이버 상품 재고 변경이 받아들여지지 않았다: 원상품 ${originProductNo} — ${JSON.stringify(response)}`,
      );
    }
  }

  /** 품절 상품을 다시 판다. 품절이 아닐 때 수량을 실으면 네이버가 거절한다 (discussions/509·2156). */
  async reopenSale(originProductNo: string, stockQuantity: number): Promise<void> {
    await this.send('PUT', `/products/origin-products/${originProductNo}/change-status`, {
      body: { statusType: 'SALE', stockQuantity },
    });
  }
}
