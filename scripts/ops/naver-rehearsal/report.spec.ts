import { summarizeProductOrders } from './report';

const row = (productOrder: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
  order: { orderId: '2026081900000', ordererName: '홍길동', ordererTel: '010-1234-5678' },
  productOrder: {
    productOrderId: '2026081900001',
    productOrderStatus: 'PAYED',
    placeOrderStatus: 'NOT_YET',
    productId: '100',
    itemNo: '200',
    unitPrice: 1000,
    initialQuantity: 3,
    remainQuantity: 3,
    shippingAddress: { name: '홍길동', baseAddress: '서울 강남구' },
    shippingMemo: '문 앞',
    ...productOrder,
  },
  ...rest,
});

describe('summarizeProductOrders', () => {
  it('칸 이름과 건수만 내고 값은 싣지 않는다', () => {
    const report = summarizeProductOrders([row(), row({ initialQuantity: undefined, shippingMemo: '' })]);

    expect(report.fields).toMatchObject({ 'order.ordererName': 2, 'productOrder.shippingMemo': 1 });
    expect(report.states).toEqual({ 'PAYED/-/NOT_YET': 2 });
    const printed = JSON.stringify(report);
    for (const secret of ['홍길동', '010-1234-5678', '강남구', '문 앞', '2026081900001']) {
      expect(printed).not.toContain(secret);
    }
  });

  it('해석 실패는 칸 이름으로 센다. 번호는 지운다', () => {
    const report = summarizeProductOrders([row({ itemNo: undefined }), row({ initialQuantity: undefined })]);
    const reasons = Object.keys(report.parseFailures).join('\n');
    expect(Object.values(report.parseFailures)).toEqual([1, 1]);
    expect(reasons).toContain('productOrder.itemNo');
    expect(reasons).not.toContain('2026081900001');
  });

  it('구분 안 되는 옵션과 일부 수량 취소를 찾는다', () => {
    const report = summarizeProductOrders([
      row({ productOption: '각인: 문구', itemNo: '100' }),
      row({ productOption: '색상: 블랙' }),
      row({ remainQuantity: 1 }, { currentClaim: { cancel: { requestQuantity: 1 } } }),
    ]);
    expect(report.optionNotIdentified).toBe(1);
    expect(report.partialCancels).toEqual([{ initial: 3, remain: 1, requestQuantity: 1 }]);
  });

  it('unitPrice 에 옵션 추가금이 들어 있는지 금액으로 가른다', () => {
    const report = summarizeProductOrders([
      row({ optionPrice: 500, initialProductAmount: 3000 }),
      row({ optionPrice: 500, initialProductAmount: 4500 }),
      row({ optionPrice: 0, initialProductAmount: 3000 }),
    ]);
    expect(report.optionPrice).toEqual({ unitPriceIncludesIt: 1, addedSeparately: 1, neither: 0 });
  });
});
