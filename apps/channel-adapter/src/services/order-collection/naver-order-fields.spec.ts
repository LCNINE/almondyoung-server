import { parseNaverProductOrderInfo } from './naver-order-fields';

const raw = {
  order: {
    orderId: '2026081900000',
    paymentDate: '2026-08-19T00:00:00.000+09:00',
    ordererName: '홍길동',
    ordererTel: '010-0000-0000',
  },
  productOrder: {
    productOrderId: '2026081900001',
    productOrderStatus: 'PAYED',
    productId: '13700000002',
    itemNo: '40000000001',
    productName: '아몬드영 세럼',
    quantity: 2,
    unitPrice: 12000,
    totalPaymentAmount: 24000,
    shippingAddress: {
      name: '홍길동',
      tel1: '010-0000-0000',
      zipCode: '06236',
      baseAddress: '서울 강남구 테헤란로 1',
      detailedAddress: '10층',
    },
  },
};

describe('parseNaverProductOrderInfo', () => {
  it('필요한 필드만 뽑아 좁힌 모양으로 돌려준다', () => {
    const parsed = parseNaverProductOrderInfo(raw);
    expect(parsed.orderId).toBe('2026081900000');
    expect(parsed.productOrderId).toBe('2026081900001');
    // 조회 키는 상품이 아니라 옵션이다 — 같은 상품의 옵션이 서로 다른 품목을 가리킨다 (discussions/3595).
    expect(parsed.channelProductId).toBe('40000000001');
    expect(parsed.quantity).toBe(2);
    expect(parsed.shippingAddress.postalCode).toBe('06236');
  });

  it('모르는 필드가 더 있어도 통과한다', () => {
    expect(() => parseNaverProductOrderInfo({ ...raw, unknownTopLevel: 1 })).not.toThrow();
  });

  it('필수 식별자가 없으면 throw 한다 — 조용히 넘기지 않는다', () => {
    expect(() =>
      parseNaverProductOrderInfo({ ...raw, productOrder: { ...raw.productOrder, productOrderId: undefined } }),
    ).toThrow();
  });

  // 클레임 칸은 공식 Q&A(commerce-api discussions/1773·3300) 기준이다. 클레임이 없는 주문에는 오지 않는다.
  it('클레임 식별·종류·현재 클레임의 취소 요청 수량을 읽는다', () => {
    const parsed = parseNaverProductOrderInfo({
      ...raw,
      productOrder: { ...raw.productOrder, claimStatus: 'CANCEL_REQUEST', claimId: 'cl-1', claimType: 'CANCEL' },
      currentClaim: { cancel: { requestQuantity: 1 } },
    });
    expect(parsed.claimId).toBe('cl-1');
    expect(parsed.claimType).toBe('CANCEL');
    expect(parsed.cancelClaimQuantity).toBe(1);
  });

  // 플래그를 모든 조회에 싣으므로 `null` 이 흔할 수 있다 — 그걸로 파싱이 터지면 네이버 주문 전부가 처리 실패로 돈다.
  it('클레임 칸이 null 이면 없는 것으로 보고 throw 하지 않는다', () => {
    const parsed = parseNaverProductOrderInfo({
      ...raw,
      productOrder: { ...raw.productOrder, claimId: null, claimType: null },
      currentClaim: null,
    });
    expect(parsed).not.toHaveProperty('claimId');
    expect(parsed).not.toHaveProperty('claimType');
    expect(parsed).not.toHaveProperty('cancelClaimQuantity');
    expect(() => parseNaverProductOrderInfo({ ...raw, currentClaim: { cancel: null } })).not.toThrow();
    expect(() =>
      parseNaverProductOrderInfo({ ...raw, currentClaim: { cancel: { requestQuantity: null } } }),
    ).not.toThrow();
  });

  it('클레임 수량이 있는데 모양이 틀리면 throw 한다 — 틀린 수량으로 조용히 취소하지 않는다', () => {
    expect(() => parseNaverProductOrderInfo({ ...raw, currentClaim: { cancel: { requestQuantity: '1' } } })).toThrow();
  });

  it('클레임 식별이 숫자로 와도 문자열로 받는다', () => {
    const parsed = parseNaverProductOrderInfo({ ...raw, productOrder: { ...raw.productOrder, claimId: 123 } });
    expect(parsed.claimId).toBe('123');
  });

  it('클레임 칸이 없어도 throw 하지 않고 키를 두지 않는다', () => {
    const parsed = parseNaverProductOrderInfo(raw);
    expect(parsed).not.toHaveProperty('claimId');
    expect(parsed).not.toHaveProperty('claimType');
    expect(parsed).not.toHaveProperty('cancelClaimQuantity');
    expect(() => parseNaverProductOrderInfo({ ...raw, currentClaim: {} })).not.toThrow();
  });

  it('unitPrice 누락 시 throw 한다 — 매출이 0 으로 조용히 기록되는 회복 불가 사태를 방지한다', () => {
    expect(() =>
      parseNaverProductOrderInfo({ ...raw, productOrder: { ...raw.productOrder, unitPrice: undefined } }),
    ).toThrow();
  });

  const withProductOrder = (overrides: Record<string, unknown>) => ({
    ...raw,
    productOrder: { ...raw.productOrder, ...overrides },
  });

  it('itemNo 가 없으면 throw 한다 — 상품번호로 짐작하면 다른 옵션이 나간다', () => {
    expect(() => parseNaverProductOrderInfo(withProductOrder({ itemNo: undefined }))).toThrow(/itemNo/);
  });

  it('옵션명을 상품명 뒤에 붙인다 — 미매핑 화면에서 어느 옵션인지 보여야 한다', () => {
    expect(parseNaverProductOrderInfo(withProductOrder({ productOption: '색상: 블랙' })).productName).toBe(
      '아몬드영 세럼 (색상: 블랙)',
    );
    expect(parseNaverProductOrderInfo(raw).productName).toBe('아몬드영 세럼');
  });

  it('줄 수량·금액은 주문 시점 값이다 — 제거 예고된 칸이 빠져도 읽는다', () => {
    const parsed = parseNaverProductOrderInfo(
      withProductOrder({
        quantity: undefined,
        totalPaymentAmount: undefined,
        initialQuantity: 3,
        remainQuantity: 1,
        initialPaymentAmount: 33000,
      }),
    );
    expect(parsed).toMatchObject({ quantity: 3, remainQuantity: 1, lineTotal: 33000 });
  });

  it.each([
    { unitPrice: 10000, optionPrice: 4000, expected: 14000 },
    { unitPrice: 11000, optionPrice: -5000, expected: 6000 },
    { unitPrice: 10000, optionPrice: 0, expected: 10000 },
    { unitPrice: 10000, optionPrice: undefined, expected: 10000 },
  ])('단가 $unitPrice 에 옵션 추가금 $optionPrice 을 더한다', ({ unitPrice, optionPrice, expected }) => {
    expect(parseNaverProductOrderInfo(withProductOrder({ unitPrice, optionPrice })).unitPrice).toBe(expected);
  });

  it('결제액 칸이 없으면 옵션 추가금을 더한 단가로 줄 금액을 센다', () => {
    const parsed = parseNaverProductOrderInfo(
      withProductOrder({
        unitPrice: 10000,
        optionPrice: 4000,
        initialQuantity: 2,
        initialPaymentAmount: undefined,
        totalPaymentAmount: undefined,
      }),
    );
    expect(parsed.lineTotal).toBe(28000);
  });

  it('수량 칸이 하나도 없으면 throw 한다', () => {
    expect(() => parseNaverProductOrderInfo(withProductOrder({ quantity: undefined }))).toThrow(/initialQuantity/);
  });

  it('배송 메모를 읽는다. 빈 메모는 두지 않는다', () => {
    expect(
      parseNaverProductOrderInfo(withProductOrder({ shippingMemo: ' 문 앞에 놓아 주세요 ' })).shippingAddress
        .deliveryNote,
    ).toBe('문 앞에 놓아 주세요');
    expect(parseNaverProductOrderInfo(withProductOrder({ shippingMemo: ' ' })).shippingAddress).not.toHaveProperty(
      'deliveryNote',
    );
  });

  it('수락 전 선물하기 주문은 배송지가 null 이어도 읽는다', () => {
    const parsed = parseNaverProductOrderInfo(
      withProductOrder({ giftReceivingStatus: 'WAIT_FOR_RECEIVING', shippingAddress: null }),
    );
    expect(parsed.awaitingGiftAcceptance).toBe(true);
    expect(
      parseNaverProductOrderInfo(withProductOrder({ giftReceivingStatus: 'RECEIVED' })).awaitingGiftAcceptance,
    ).toBe(false);
  });

  it('배송비는 지역 추가분을 더하고 할인을 뺀 값이고 묶음배송 번호를 함께 돌려준다', () => {
    expect(
      parseNaverProductOrderInfo(
        withProductOrder({
          packageNumber: 'pkg-1',
          deliveryFeeAmount: 3000,
          sectionDeliveryFee: 5000,
          deliveryDiscountAmount: 1000,
        }),
      ),
    ).toMatchObject({ packageNumber: 'pkg-1', shippingFee: 7000 });
  });
});
