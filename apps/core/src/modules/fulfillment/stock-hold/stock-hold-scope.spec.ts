import { stockHoldBlockOf } from './stock-hold-scope';

const box = {
  id: 'box-1',
  status: 'draft',
  supplierId: null,
  warehouseId: 'warehouse-1',
  recoveryCode: null,
};

describe('배정 제외·발송 보류 대상 경계', () => {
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
