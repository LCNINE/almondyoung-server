import { Injectable } from '@nestjs/common';
import { NaverProductClient, type NaverOptionStock } from '../../adapters/naver/clients/naver-product.client';
import { resolveNaverStockTarget, type NaverStockTarget } from './naver-stock.target';

export type StockSend = { channelItemId: string; quantity: number };

export type PreparedNaverWrite = {
  originProductNo: string;
  wasOutOfStock: boolean;
  sends: (StockSend & { target: Exclude<NaverStockTarget, { kind: 'unsupported' }> })[];
};

/** 네이버만 부른다 — DB 를 모른다. */
@Injectable()
export class NaverStockWriter {
  constructor(private readonly client: NaverProductClient) {}

  async prepare(
    originProductNo: string,
    sends: readonly StockSend[],
  ): Promise<{ write: PreparedNaverWrite; unsupported: { channelItemId: string; reason: string }[] }> {
    const product = await this.client.getOriginProduct(originProductNo);
    const prepared: PreparedNaverWrite['sends'] = [];
    const unsupported: { channelItemId: string; reason: string }[] = [];

    for (const send of sends) {
      const { channelItemId } = send;
      const target = resolveNaverStockTarget(product, channelItemId);
      if (target.kind === 'unsupported') {
        unsupported.push({ channelItemId, reason: target.reason });
      } else if (target.kind === 'product' && !(await this.client.isChannelProductOf(channelItemId, originProductNo))) {
        // 지워진 옵션 번호를 상품 재고로 보내면 그 품목의 수량이 상품 전체의 수량이 된다.
        unsupported.push({ channelItemId, reason: '채널상품번호가 아니다' });
      } else {
        prepared.push({ ...send, target });
      }
    }

    const wasOutOfStock = product.statusType === 'OUTOFSTOCK';
    return { write: { originProductNo, wasOutOfStock, sends: prepared }, unsupported };
  }

  async write({ originProductNo, wasOutOfStock, sends }: PreparedNaverWrite): Promise<void> {
    const optionCombinations: NaverOptionStock[] = [];
    const optionStandards: NaverOptionStock[] = [];
    const productQuantities: number[] = [];
    for (const { quantity, target } of sends) {
      if (target.kind === 'product') {
        productQuantities.push(quantity);
        continue;
      }
      const list = target.kind === 'combination' ? optionCombinations : optionStandards;
      list.push({ id: target.id, stockQuantity: quantity, usable: target.usable });
    }

    const sent = [...optionCombinations, ...optionStandards].map((option) => option.stockQuantity);
    if (sent.length) {
      await this.client.updateOptionStock(originProductNo, { optionCombinations, optionStandards });
    }
    if (productQuantities.length) {
      // 채널상품이 둘이어도 원상품의 재고는 하나다 — 넘치게 팔지 않도록 작은 쪽을 보낸다.
      const quantity = Math.min(...productQuantities);
      await this.client.updateProductStock(originProductNo, quantity);
      sent.push(quantity);
    }

    if (wasOutOfStock && sent.some((quantity) => quantity > 0)) await this.reopenIfStillSoldOut(originProductNo);
  }

  /** 재고를 넣으면 네이버가 스스로 판매중으로 바꾸기도 한다. 아직 품절일 때만 푼다. */
  private async reopenIfStillSoldOut(originProductNo: string): Promise<void> {
    const { statusType, stockQuantity } = await this.client.getOriginProduct(originProductNo);
    if (statusType === 'OUTOFSTOCK' && stockQuantity > 0) {
      await this.client.reopenSale(originProductNo, stockQuantity);
    }
  }
}
