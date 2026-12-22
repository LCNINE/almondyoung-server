import { NotFoundError } from '@app/shared';
import { loadStockHoldScope } from '../fulfillment/stock-hold/stock-hold-scope';
import { OrderActionReadinessReader } from './order-action-readiness.reader';

jest.mock('../fulfillment/stock-hold/stock-hold-scope', () => ({ loadStockHoldScope: jest.fn() }));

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
    });
    targets.liveShipmentsOfOrder.mockResolvedValue([]);
    salesOrders.cancellableQuantities.mockResolvedValue(new Map([['line-id', 1]]));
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

  it('수령인 상자가 없고 창고 출고주문이 없으면 입력 전 거절 사유를 준다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: null as never,
      fulfillmentWarehouseId: null as never,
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
    });
    targets.liveShipmentsOfOrder.mockResolvedValue([{ id: 'shipment-id', status: 'draft', supplierHandoffId: null }]);
    jest.mocked(loadStockHoldScope).mockResolvedValue({
      fulfillmentOrderIds: ['fulfillment-id'],
      itemIds: [],
      boxIds: ['shipment-id'],
      blocked: 'SUPPLIER_BOX',
    });

    const blocked = await reader.read('order-id', actor);
    expect(blocked.actions.ship_hold).toMatchObject({ state: 'blocked', reasonCode: 'SUPPLIER_BOX' });

    tx.select.mockImplementationOnce(() => ({
      from: () => ({ where: () => ({ limit: async () => [{ id: 'fulfillment-id' }] }) }),
    }));
    const release = await reader.read('order-id', actor);
    expect(release.actions.ship_hold.state).toBe('can_start');
    expect(loadStockHoldScope).toHaveBeenCalledWith(tx, 'shipment-id', { knownShipmentExists: true });
  });
});
