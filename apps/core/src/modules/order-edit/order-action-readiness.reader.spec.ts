import { NotFoundError } from '@app/shared';
import { loadStockHoldScope } from '../fulfillment/stock-hold/stock-hold-scope';
import { purchasedRemainingByLine } from '../sales-order/extra-send/send-extra-remaining';
import { OrderActionReadinessReader } from './order-action-readiness.reader';

jest.mock('../fulfillment/stock-hold/stock-hold-scope', () => ({ loadStockHoldScope: jest.fn() }));
jest.mock('../sales-order/extra-send/send-extra-remaining', () => ({
  ...jest.requireActual('../sales-order/extra-send/send-extra-remaining'),
  purchasedRemainingByLine: jest.fn(),
}));

describe('OrderActionReadinessReader', () => {
  const actor = { id: 'staff-id', roles: ['staff'] };
  const tx = {
    select: jest.fn(() => ({
      from: () => ({ where: () => ({ limit: async (): Promise<{ id: string }[]> => [] }) }),
    })),
  };
  const db = { run: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) };
  const targets = {
    actionReadinessBase: jest.fn(async () => ({
      status: 'delivered',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    })),
    liveShipmentsOfOrder: jest.fn(async () => [] as { id: string; status: string; supplierHandoffId: string | null }[]),
  };
  const salesOrders = { cancellableQuantities: jest.fn(async () => new Map([['line-id', 1]])) };
  const checkpoints = { check: jest.fn(() => true) };
  const reader = new OrderActionReadinessReader(
    db as never,
    targets as never,
    salesOrders as never,
    checkpoints as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    targets.actionReadinessBase.mockResolvedValue({
      status: 'delivered',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    targets.liveShipmentsOfOrder.mockResolvedValue([]);
    salesOrders.cancellableQuantities.mockResolvedValue(new Map([['line-id', 1]]));
    jest.mocked(purchasedRemainingByLine).mockResolvedValue(new Map([['line-id', 2]]));
    checkpoints.check.mockReturnValue(true);
  });

  it('배송 완료에도 남은 일부 수량이 있으면 취소를 시작할 수 있다', async () => {
    const result = await reader.read('order-id', actor);

    expect(result.actions.cancel.state).toBe('can_start');
    expect(targets.actionReadinessBase).toHaveBeenCalledTimes(1);
    expect(salesOrders.cancellableQuantities).toHaveBeenCalledTimes(1);
    expect(salesOrders.cancellableQuantities).toHaveBeenCalledWith('order-id', ['line-id'], tx);
  });

  it('취소 가능 수량이 없으면 반품 안내 사유로 막는다', async () => {
    salesOrders.cancellableQuantities.mockResolvedValue(new Map([['line-id', 0]]));

    const result = await reader.read('order-id', actor);

    expect(result.actions.cancel).toMatchObject({ state: 'blocked', reasonCode: 'CANCEL_NO_QUANTITY' });
  });

  it('처음 산 줄의 남은 수량이 모두 0이면 추가 발송 시작을 막는다', async () => {
    jest.mocked(purchasedRemainingByLine).mockResolvedValue(new Map([['line-id', 0]]));

    const result = await reader.read('order-id', actor);

    expect(result.actions.send_extra).toMatchObject({ state: 'blocked', reasonCode: 'SEND_EXTRA_NO_REMAINING' });
    expect(purchasedRemainingByLine).toHaveBeenCalledWith(tx, 'order-id');
  });

  it('배송이 끝나 취소 가능 수량이 0이어도 취소되지 않은 줄은 다시 보낼 수 있다', async () => {
    salesOrders.cancellableQuantities.mockResolvedValue(new Map([['line-id', 0]]));

    const result = await reader.read('order-id', actor);

    expect(result.actions.send_extra.state).toBe('can_start');
  });

  it('수령인 상자가 없고 창고 출고주문이 없으면 입력 전 거절 사유를 준다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: null as never,
      fulfillmentWarehouseId: null as never,
      fulfillmentOrderCount: 0,
    });

    const result = await reader.read('order-id', actor);

    expect(result.actions.recipient.reasonCode).toBe('RECIPIENT_NO_BOX');
    expect(result.actions.send_extra.reasonCode).toBe('SEND_EXTRA_NO_FULFILLMENT_ORDER');
  });

  it('쓰기 권한이 없으면 수량 쿼리를 생략하고 권한 부족으로 답한다', async () => {
    checkpoints.check.mockReturnValue(false);

    const result = await reader.read('order-id', actor);

    expect(result.actions.cancel).toMatchObject({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_NOT_PERMITTED',
      requiredPermissions: ['order.order.edit', 'order.order.cancel'],
    });
    expect(salesOrders.cancellableQuantities).not.toHaveBeenCalled();
    expect(purchasedRemainingByLine).not.toHaveBeenCalled();
  });

  it('주문이 없으면 권한·수량 조회 전에 404로 끝난다', async () => {
    targets.actionReadinessBase.mockResolvedValueOnce(null as never);

    await expect(reader.read('unknown-order', actor)).rejects.toBeInstanceOf(NotFoundError);
    expect(checkpoints.check).not.toHaveBeenCalled();
  });

  it('공급처 상자는 보류 시작을 막고 기존 보류 해제는 열어 둔다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    targets.liveShipmentsOfOrder.mockResolvedValue([{ id: 'shipment-id', status: 'draft', supplierHandoffId: null }]);
    jest.mocked(loadStockHoldScope).mockResolvedValue({
      fulfillmentOrderIds: ['fulfillment-id'],
      itemIds: [],
      boxIds: ['shipment-id'],
      blocked: 'SUPPLIER_BOX',
    });

    const blocked = await reader.read('order-id', actor);
    expect(blocked.shipHold[0]).toMatchObject({ state: 'blocked', reasonCode: 'SUPPLIER_BOX' });

    tx.select.mockImplementationOnce(() => ({
      from: () => ({ where: () => ({ limit: async () => [{ id: 'fulfillment-id' }] }) }),
    }));
    const release = await reader.read('order-id', actor);
    expect(release.shipHold[0].state).toBe('can_start');
    expect(loadStockHoldScope).toHaveBeenCalledWith(tx, 'shipment-id', { knownShipmentExists: true });
  });

  it('상자 두 개의 보류 가능 여부를 각 상자 id로 돌려준다', async () => {
    targets.liveShipmentsOfOrder.mockResolvedValue([
      { id: 'box-a', status: 'draft', supplierHandoffId: null },
      { id: 'box-b', status: 'draft', supplierHandoffId: null },
    ]);
    jest.mocked(loadStockHoldScope).mockImplementation(async (_tx, shipmentId) => ({
      fulfillmentOrderIds: ['fulfillment-id'],
      itemIds: [],
      boxIds: [shipmentId],
      blocked: shipmentId === 'box-a' ? 'SUPPLIER_BOX' : null,
    }));

    const result = await reader.read('order-id', actor);

    expect(result).toHaveProperty('shipHold', [
      expect.objectContaining({ shipmentId: 'box-a', state: 'blocked', reasonCode: 'SUPPLIER_BOX' }),
      expect.objectContaining({ shipmentId: 'box-b', state: 'can_start' }),
    ]);
  });

  it('읽기 전용 역할도 상자마다 회색 단추의 필요 권한을 받는다', async () => {
    checkpoints.check.mockReturnValue(false);
    targets.liveShipmentsOfOrder.mockResolvedValue([{ id: 'box-a', status: 'draft', supplierHandoffId: null }]);

    const result = await reader.read('order-id', actor);

    expect(targets.liveShipmentsOfOrder).toHaveBeenCalledTimes(1);
    expect(result).toHaveProperty('shipHold', [
      expect.objectContaining({
        shipmentId: 'box-a',
        state: 'blocked',
        reasonCode: 'ORDER_EDIT_NOT_PERMITTED',
        requiredPermissions: ['fulfillment.order.hold'],
      }),
    ]);
  });

  it('출고주문이 여러 개면 임의 한 행을 골라 더 보내기를 열지 않는다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 2,
    });

    const result = await reader.read('order-id', actor);

    expect(result.actions.send_extra).toMatchObject({ state: 'blocked', reasonCode: 'SEND_EXTRA_MULTI_FO' });
  });
});
