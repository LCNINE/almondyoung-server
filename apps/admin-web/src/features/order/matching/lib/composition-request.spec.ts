import { buildCompositionRequest } from './composition-request';

const SKU = '22222222-2222-4222-8222-222222222222';
const links = [{ skuId: SKU, quantity: 2 }];

describe('주문 화면의 재고 구성 저장 요청', () => {
  it('이미 매칭된 옵션은 판매 값을 보내지 않고 빈 정책으로 재고만 바꾼다', () => {
    const request = buildCompositionRequest(
      { variantId: 'v1', matchingStatus: 'matched', matchingId: 'm1' },
      links
    );

    expect(request).toEqual({
      route: 'upsert',
      variantId: 'v1',
      data: { links, policy: {} },
    });
  });

  it('연결을 모두 지울 때도 빈 정책을 함께 보내 판매 값을 고르지 않는다', () => {
    const request = buildCompositionRequest(
      { variantId: 'v1', matchingStatus: 'matched', matchingId: 'm1' },
      []
    );

    expect(request.data).toEqual({ links: [], policy: {} });
  });

  it('매칭이 없는 옵션도 판매 값을 보내지 않는다. 기본값은 서버가 정한다', () => {
    const request = buildCompositionRequest(
      { variantId: 'v1', matchingStatus: undefined, matchingId: undefined },
      links
    );

    expect(request).toEqual({
      route: 'upsert',
      variantId: 'v1',
      data: { links, policy: {} },
    });
  });

  it('아직 정하지 않은 매칭은 판매 정책 없이 재고만 보낸다', () => {
    const request = buildCompositionRequest(
      { variantId: 'v1', matchingStatus: 'pending', matchingId: 'm1' },
      links
    );

    expect(request).toEqual({
      route: 'resolve',
      id: 'm1',
      data: {
        ignore: false,
        strategy: 'variant',
        links,
        skuMappings: links,
        isGift: false,
      },
    });
    expect(request.data).not.toHaveProperty('stockPolicy');
    expect(JSON.stringify(request)).not.toContain('preStockSellable');
  });
});
