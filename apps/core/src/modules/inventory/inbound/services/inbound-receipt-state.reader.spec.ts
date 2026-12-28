import type { ReservationReleasePreview, StockRemoval } from '../kernel/inbound-reservation-release.port';
import { InboundReceiptStateReader } from './inbound-receipt-state.reader';

jest.mock('../../core/services/usual-shelf', () => ({ resolveUsualShelves: () => Promise.resolve(new Map()) }));

const row = {
  lineId: 'line',
  warehouseId: 'warehouse',
  receiptStatus: 'posted',
  skuId: 'sku',
  quantity: 10,
  putawayFromOriginQty: 2,
  canceledQty: 0,
  returnedQty: 0,
  pendingQty: 8,
  originValid: true,
  eventExists: true,
  isStagingOrigin: true,
  invalidReceipt: false,
  onHandQty: '8',
  bucketPendingQty: '8',
  custodyQty: '0',
};

function build(missingQty: number, changes: Partial<typeof row> = {}) {
  const tx = { execute: () => Promise.resolve([{ ...row, ...changes }]) };
  const dbService = { run: (fn: (trx: typeof tx) => unknown) => fn(tx) };
  const preview = jest
    .fn<Promise<ReservationReleasePreview>, [StockRemoval, unknown]>()
    .mockResolvedValue({ orderCount: 1, quantity: 1, missingQty, heldBy: [] });
  const reader = new InboundReceiptStateReader(dbService as never, { preview });

  return { preview, read: () => reader.getLineState({ lineId: 'line', warehouseId: 'warehouse' }) };
}

describe('InboundReceiptStateReader.getLineState 취소할 수 있는 수량', () => {
  it.each([
    [0, 8],
    [3, 5],
    [9, 0],
  ])('작업 중인 주문이 %i개를 잡으면 %i개만 취소·회송할 수 있다', async (missingQty, expected) => {
    const { preview, read } = build(missingQty);

    const state = await read();

    expect(preview.mock.calls[0][0]).toEqual({ skuId: 'sku', warehouseId: 'warehouse', quantity: 8 });
    expect(state).toMatchObject({
      canCancel: true,
      cancelBlockReason: null,
      cancelableQty: expected,
      returnableQty: expected,
      cancelReservations: { missingQty },
    });
  });

  it('취소할 수 없는 줄은 미리보기를 부르지 않는다', async () => {
    const { preview, read } = build(0, {
      putawayFromOriginQty: 10,
      pendingQty: 0,
      onHandQty: '0',
      bucketPendingQty: '0',
    });

    expect(await read()).toMatchObject({
      canCancel: false,
      cancelableQty: 0,
      returnableQty: 0,
      cancelReservations: null,
    });
    expect(preview).not.toHaveBeenCalled();
  });
});

it('줄이 다른 창고에 있으면 앱이 알아볼 전용 코드로 거절한다', async () => {
  const { read } = build(0, { warehouseId: 'other' });

  await expect(read()).rejects.toMatchObject({
    message: 'warehouse mismatch',
    status: 403,
    response: { code: 'RECEIPT_LINE_WAREHOUSE_MISMATCH' },
  });
});
