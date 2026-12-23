import { expect, it } from 'vitest';
import { validateOperationResult } from './operationResult';
it('does not confirm a malformed success response used for inventory counts', () => {
  expect(() => validateOperationResult('/inbound/simple', {})).toThrow();
  expect(() =>
    validateOperationResult('/shipments/one/simple-outbound-scans', {
      lines: [],
    })
  ).toThrow();
  expect(() =>
    validateOperationResult('/stocktaking/scan-product', {
      lineId: 'l',
      countedQuantity: 2,
    })
  ).toThrow();
  expect(() =>
    validateOperationResult('/inbound/simple', {
      id: 'r',
      lines: [{ id: 'l', skuId: 's', quantity: 2 }],
    })
  ).not.toThrow();
});

it('새 실사 상품 추가의 손상된 응답을 확인 완료로 만들지 않는다', () => {
  expect(() =>
    validateOperationResult('/stocktaking/count-items', {})
  ).toThrow();
  expect(() =>
    validateOperationResult('/stocktaking/count-items', {
      lineId: 'l',
      countedQuantity: 0,
      lineRevision: 1,
    })
  ).not.toThrow();
});
it('취소 성공은 출처별 결과 필드를 확인한다', () => {
  expect(() => validateOperationResult('/inbound/cancel', {})).toThrow();
  expect(() =>
    validateOperationResult('/inbound/cancel', { success: true })
  ).not.toThrow();
  expect(() =>
    validateOperationResult('/inbound/putaway/cancel', {})
  ).toThrow();
  expect(() =>
    validateOperationResult('/inbound/putaway/cancel', { success: true })
  ).not.toThrow();
  expect(() =>
    validateOperationResult('/purchase-orders/receipt-lines/one/cancel', {})
  ).toThrow();
  expect(() =>
    validateOperationResult('/purchase-orders/receipt-lines/one/cancel', {
      receiptLineId: 'one',
      poId: 'p',
      skuId: 's',
      quantity: 4,
    })
  ).not.toThrow();
});
it('묶음 적치 결과는 선반을 기억했는지와 적치 기록이 있어야 한다', () => {
  const path = '/inbound/putaway/batch';
  expect(() => validateOperationResult(path, { success: true })).toThrow();
  expect(() =>
    validateOperationResult(path, {
      success: true,
      usualShelfSet: false,
      workLogIds: ['log-1'],
    })
  ).not.toThrow();
});
it('위치 출고 결과는 위치 식별자와 수량 관계가 있어야 한다', () => {
  const path = '/shipments/s/location-outbound-scans';
  const value = {
    shipmentId: 's',
    status: 'in_progress',
    lines: [{ shipmentLineId: 'l', qty: 2, pickedQty: 0, inspectedQty: 0 }],
  };
  expect(() => validateOperationResult(path, value)).toThrow();
  const source = {
    shipmentLineId: 'l',
    skuId: 'sku',
    sourceLocationId: 'B',
    sourceLocationCode: 'B',
    allocatedQty: 2,
    pickedQty: 0,
    remainingQty: 2,
  };
  expect(() =>
    validateOperationResult(path, {
      ...value,
      warehouseId: 'w',
      sources: [source],
    })
  ).not.toThrow();
  expect(() =>
    validateOperationResult(path, {
      ...value,
      warehouseId: 'w',
      sources: [{ ...source, remainingQty: 9 }],
    })
  ).toThrow();
});
it('위치 출고의 다른 송장·창고 응답은 확인 완료로 인정하지 않는다', () => {
  const result = {
    shipmentId: 's',
    warehouseId: 'w',
    status: 'shipped',
    lines: [],
    sources: [],
  };
  expect(() =>
    validateOperationResult('/shipments/s/location-outbound-scans', {
      ...result,
      shipmentId: 'other',
    })
  ).toThrow();
  expect(() =>
    validateOperationResult('/shipments/s/location-outbound-scans', result, {
      warehouseId: 'other',
    })
  ).toThrow();
});

it.each(['starts', 'scans', 'forces'])(
  'does not treat a preparation_blocked marker on location outbound %s as a success snapshot',
  (action) => {
    expect(() =>
      validateOperationResult(`/shipments/s/location-outbound-${action}`, {
        outcome: 'preparation_blocked',
        code: 'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
        reasonCode: 'SOURCE_INSUFFICIENT',
        batchId: 'batch',
        invalidatedPlanId: null,
        recovery: 'retry_preparation',
      })
    ).toThrow();
  }
);

it('발주 검수 결과는 검수 id 와 품목별 받은 수량이 있어야 한다', () => {
  const path = '/purchase-orders/po-1/inspections';

  expect(() =>
    validateOperationResult(path, { poId: 'po-1', lines: [] })
  ).toThrow();
  expect(() =>
    validateOperationResult(path, {
      inspectionId: 'i-1',
      poId: 'po-1',
      receiptId: null,
      extraReceiptId: null,
      lines: [{ skuId: 's', receivedQty: 0, extraQty: 0, discrepancy: null }],
    })
  ).not.toThrow();
});

it('인쇄대기 입고의 손상된 응답을 확인 완료로 만들지 않는다', () => {
  expect(() =>
    validateOperationResult('/inventory/label-queue/receive', {})
  ).toThrow();
  expect(() =>
    validateOperationResult('/inventory/label-queue/receive', {
      received: 1,
      lineIds: ['l'],
    })
  ).not.toThrow();
});
