import { GlobalExceptionFilter } from '@app/shared';
import { assertStockHoldScope, stockHoldBlockOf, type StockHoldBlock } from './stock-hold-scope';

const box = {
  id: 'box-1',
  status: 'draft',
  supplierId: null,
  warehouseId: 'warehouse-1',
  recoveryCode: null,
};

describe('배정 제외·발송 보류 대상 경계', () => {
  it.each([
    ['NO_ORDER', '처리할 출고주문이 없습니다.'],
    ['SUPPLIER_BOX', '공급처 상자는 처리할 수 없어요.'],
    ['SELLMATE_BOX', '셀메이트가 출고하는 상자는 처리할 수 없어요.'],
    ['IN_PROGRESS', '이미 출고 준비가 진행 중인 상자가 있어요.'],
  ] as const)('%s 거절 사유를 실제 HTTP 응답으로 보낸다', (blocked, message) => {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => reply,
        getRequest: () => ({ method: 'POST', url: '/shipments/box-1/ship-hold' }),
      }),
    } as never;

    try {
      assertStockHoldScope({ fulfillmentOrderIds: [], itemIds: [], boxIds: [], blocked: blocked as StockHoldBlock });
    } catch (error) {
      new GlobalExceptionFilter().catch(error, host);
    }

    expect(body).toMatchObject({ code: 'STOCK_HOLD_BLOCKED', message });
  });

  it('출고 진행 중이거나 배치에 든 상자는 막는다', () => {
    expect(stockHoldBlockOf([{ ...box, status: 'planned' }], new Set(), new Set())).toBe('IN_PROGRESS');
    expect(stockHoldBlockOf([box], new Set([box.id]), new Set())).toBe('IN_PROGRESS');
    expect(stockHoldBlockOf([{ ...box, recoveryCode: 'recover' }], new Set(), new Set())).toBe('IN_PROGRESS');
  });

  it('공급처·셀메이트 상자를 별도로 막고 정상 draft만 통과시킨다', () => {
    expect(stockHoldBlockOf([{ ...box, supplierId: 'supplier-1' }], new Set(), new Set())).toBe('SUPPLIER_BOX');
    expect(stockHoldBlockOf([box], new Set(), new Set([box.id]))).toBe('SELLMATE_BOX');
    expect(stockHoldBlockOf([box], new Set(), new Set())).toBeNull();
    expect(stockHoldBlockOf([], new Set(), new Set())).toBe('NO_ORDER');
  });
});
