import { HttpService } from '@nestjs/axios';
import { NaverAuthService } from '../../adapters/naver/clients/naver-auth.client';
import { NaverProductClient } from '../../adapters/naver/clients/naver-product.client';
import type { NaverOriginProduct } from '../../zods/naver/naver.product.zod';
import type { MarketStockItem } from '../../types';
import type { StockSend } from './market-stock.writer';
import { NaverStockWriter } from './naver-stock.writer';

const read = (over: Partial<NaverOriginProduct> = {}): NaverOriginProduct => ({
  statusType: 'SALE',
  stockQuantity: 7,
  detailAttribute: { optionInfo: null },
  ...over,
});

const options = {
  optionInfo: {
    optionCombinations: [
      { id: 11, usable: true },
      { id: 12, usable: false },
    ],
  },
};

describe('NaverStockWriter', () => {
  let get: jest.SpyInstance;
  let isChannelProduct: jest.SpyInstance;
  let updateOption: jest.SpyInstance;
  let updateProduct: jest.SpyInstance;
  let reopen: jest.SpyInstance;
  let writer: NaverStockWriter;

  beforeEach(() => {
    const http = new HttpService();
    const client = new NaverProductClient(http, new NaverAuthService(http));
    get = jest.spyOn(client, 'getOriginProduct').mockResolvedValue(read());
    isChannelProduct = jest.spyOn(client, 'isChannelProductOf').mockResolvedValue(true);
    updateOption = jest.spyOn(client, 'updateOptionStock').mockResolvedValue();
    updateProduct = jest.spyOn(client, 'updateProductStock').mockResolvedValue();
    reopen = jest.spyOn(client, 'reopenSale').mockResolvedValue();
    writer = new NaverStockWriter(client);
  });

  afterEach(() => jest.restoreAllMocks());

  const send = async (...sends: StockSend[]) => {
    const prepared = await writer.prepare('100', sends);
    await writer.write(prepared.write);
    return prepared;
  };

  describe('묶음', () => {
    const plan = (...ids: string[]) =>
      ids.map((channelItemId) => ({ channelItemId, quantity: 1, cause: 'changed' as const }));
    const items = (...rows: [string, string | null][]) =>
      new Map(rows.map(([id, parentProductId]) => [id, { parentProductId } as MarketStockItem]));

    it('원상품마다 묶고, 묶음은 첫 줄의 자리에서 나간다', () => {
      const { batches, unsendable } = writer.batches(plan('a', 'b', 'c'), items(['a', 'P'], ['b', 'Q'], ['c', 'P']));

      expect(batches.map(({ key, sends }) => [key, sends.map((row) => row.channelItemId)])).toEqual([
        ['P', ['a', 'c']],
        ['Q', ['b']],
      ]);
      expect(unsendable).toEqual([]);
    });

    it('원상품번호를 모르면 묶지 않고 이유를 준다', () => {
      const { batches, unsendable } = writer.batches(plan('a', '처음 보는 상품'), items(['a', null]));

      expect(batches).toEqual([]);
      expect(unsendable).toEqual([
        { channelItemId: 'a', reason: '원상품번호를 모릅니다. 첫 주문이 오면 저절로 보냅니다' },
        { channelItemId: '처음 보는 상품', reason: '원상품번호를 모릅니다. 첫 주문이 오면 저절로 보냅니다' },
      ]);
    });
  });

  it('거절 뒤에는 쉬지 않고, 장애와 그 상품만의 거절을 가른다', () => {
    const failed = (status: number) => writer.failureKind(Object.assign(new Error(), { status }));

    expect(writer.restAfterRejectionMs).toBe(0);
    expect([failed(503), failed(400)]).toEqual(['unavailable', 'rejected']);
  });

  describe('옵션 재고', () => {
    it('옵션 둘은 한 요청에 묶고, 숨긴 옵션은 숨긴 채로 보낸다', async () => {
      get.mockResolvedValue(read({ detailAttribute: options }));

      await send({ channelItemId: '11', quantity: 3 }, { channelItemId: '12', quantity: 4 });

      expect(updateOption.mock.calls).toEqual([
        [
          '100',
          {
            optionCombinations: [
              { id: 11, stockQuantity: 3, usable: true },
              { id: 12, stockQuantity: 4, usable: false },
            ],
            optionStandards: [],
          },
        ],
      ]);
      expect(updateProduct).not.toHaveBeenCalled();
      expect(isChannelProduct).not.toHaveBeenCalled();
    });

    it('표준형 옵션은 표준형 목록에 싣는다', async () => {
      get.mockResolvedValue(
        read({
          detailAttribute: { optionInfo: { useStockManagement: true, optionStandards: [{ id: 21, usable: true }] } },
        }),
      );

      await send({ channelItemId: '21', quantity: 2 });

      expect(updateOption.mock.calls).toEqual([
        ['100', { optionCombinations: [], optionStandards: [{ id: 21, stockQuantity: 2, usable: true }] }],
      ]);
    });

    it('지워진 옵션 번호인데 지금은 옵션 없는 상품이면 아무것도 쓰지 않는다', async () => {
      isChannelProduct.mockResolvedValue(false);

      const { unsupported } = await send({ channelItemId: '11', quantity: 3 });

      expect(unsupported).toEqual([{ channelItemId: '11', reason: '채널상품번호가 아닙니다' }]);
      expect(isChannelProduct).toHaveBeenCalledWith('11', '100');
      expect(updateOption).not.toHaveBeenCalled();
      expect(updateProduct).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('보낼 수 없는 옵션은 이유를 남기고 나머지만 보낸다', async () => {
      get.mockResolvedValue(read({ detailAttribute: options }));

      const { unsupported } = await send({ channelItemId: '99', quantity: 1 }, { channelItemId: '11', quantity: 3 });

      expect(unsupported).toEqual([{ channelItemId: '99', reason: '이 상품에 없는 옵션입니다' }]);
      expect(updateOption.mock.calls).toEqual([
        ['100', { optionCombinations: [{ id: 11, stockQuantity: 3, usable: true }], optionStandards: [] }],
      ]);
    });
  });

  describe('상품 재고', () => {
    it.each([
      [9, 4],
      [4, 9],
    ])('같은 상품의 채널상품이 둘이면 작은 수량을 한 번 보낸다 (%i, %i)', async (first, second) => {
      await send({ channelItemId: '200', quantity: first }, { channelItemId: '201', quantity: second });

      expect(updateProduct.mock.calls).toEqual([['100', 4]]);
      expect(updateOption).not.toHaveBeenCalled();
    });

    it('부른 쪽이 보낼 것을 모두 걸러 냈으면 아무것도 부르지 않는다', async () => {
      const { write } = await writer.prepare('100', [{ channelItemId: '200', quantity: 5 }]);
      get.mockClear();

      await writer.write({ ...write, wasOutOfStock: true, sends: [] });

      expect(get).not.toHaveBeenCalled();
      expect(updateOption).not.toHaveBeenCalled();
      expect(updateProduct).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();
    });
  });

  describe('품절 풀기', () => {
    const soldOut = () => read({ statusType: 'OUTOFSTOCK', stockQuantity: 0 });

    it('보낸 뒤에도 품절이면 다시 조회한 수량으로 한 번 판매 재개한다', async () => {
      get.mockResolvedValueOnce(soldOut()).mockResolvedValueOnce(read({ statusType: 'OUTOFSTOCK', stockQuantity: 3 }));

      await send({ channelItemId: '200', quantity: 5 });

      expect(reopen.mock.calls).toEqual([['100', 3]]);
    });

    it('판매 재개가 거절되면 던진다 — 보낸 것으로 남으면 품절인 채 멈춘다', async () => {
      get.mockResolvedValueOnce(soldOut()).mockResolvedValueOnce(read({ statusType: 'OUTOFSTOCK', stockQuantity: 5 }));
      reopen.mockRejectedValueOnce(new Error('네이버 400'));

      await expect(send({ channelItemId: '200', quantity: 5 })).rejects.toThrow('네이버 400');
    });

    it.each<[string, Partial<NaverOriginProduct>]>([
      ['이미 SALE 로 바뀌었으면', { statusType: 'SALE', stockQuantity: 5 }],
      ['재고가 아직 0 이면', { statusType: 'OUTOFSTOCK', stockQuantity: 0 }],
    ])('%s 판매 재개하지 않는다', async (_case, after) => {
      get.mockResolvedValueOnce(soldOut()).mockResolvedValueOnce(read(after));

      await send({ channelItemId: '200', quantity: 5 });

      expect(get).toHaveBeenCalledTimes(2);
      expect(reopen).not.toHaveBeenCalled();
    });

    it.each(['SALE', 'SUSPENSION'] as const)('%s 상품은 재고만 보내고 다시 조회하지 않는다', async (statusType) => {
      get.mockResolvedValue(read({ statusType }));

      await send({ channelItemId: '200', quantity: 5 });

      expect(updateProduct.mock.calls).toEqual([['100', 5]]);
      expect(get).toHaveBeenCalledTimes(1);
      expect(reopen).not.toHaveBeenCalled();
    });

    it('0 만 보내면 다시 조회하지 않는다', async () => {
      get.mockResolvedValue(soldOut());

      await send({ channelItemId: '200', quantity: 0 });

      expect(updateProduct.mock.calls).toEqual([['100', 0]]);
      expect(get).toHaveBeenCalledTimes(1);
      expect(reopen).not.toHaveBeenCalled();
    });
  });
});
