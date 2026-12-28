import type { StockEventDetailDto } from '@/lib/types/dto/inventory';

/** 직접 입고 20개, 원가 5,000원 */
export const stockEventDetail = (
  over: Partial<StockEventDetailDto> = {}
): StockEventDetailDto => ({
  id: 'e-1',
  occurredAt: '2026-12-28T02:05:00.000Z',
  recordedAt: '2026-12-28T02:06:00.000Z',
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '5ml 블랙',
  groupName: '속눈썹 글루',
  barcode: '10000000001',
  supplierId: 's-1',
  supplierName: '한국',
  warehouseId: 'w-1',
  warehouseName: '부천 창고',
  locationCode: 'INBOUND',
  locationName: '입고존',
  direction: 'in',
  quantity: 20,
  unitCost: 5000,
  amount: 100000,
  reason: 'simple_inbound',
  actorId: 'u-1',
  receiptId: 'r-1',
  lineId: 'l-1',
  source: 'direct',
  memo: null,
  noteStatus: 'none',
  hasNote: false,
  editable: true,
  lastEditId: 'edit-1',
  lastEditedAt: null,
  minQuantity: 1,
  maxQuantity: null,
  quantityLock: null,
  warehouseLock: null,
  deleteLock: null,
  cancelableQty: 20,
  returnableQty: 20,
  heldBy: [],
  putawayQty: 0,
  returnedQty: 0,
  notes: [],
  ...over,
});

/** 재고 조정으로 3개 늘린 기록 */
export const adjustEventDetail = (
  over: Partial<StockEventDetailDto> = {}
): StockEventDetailDto =>
  stockEventDetail({
    type: 'adjust',
    transitionType: 'ADJUST_UP',
    quantity: 3,
    unitCost: 900,
    amount: 2700,
    reason: '재고조정 · 실사 조정',
    receiptId: null,
    lineId: null,
    source: null,
    warehouseLock: '재고 조정 기록은 창고를 바꿀 수 없어요.',
    cancelableQty: null,
    returnableQty: null,
    ...over,
  });
