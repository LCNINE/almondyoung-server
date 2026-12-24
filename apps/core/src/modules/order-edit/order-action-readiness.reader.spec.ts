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
      lineIds: ['line-id'],
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    })),
    liveShipmentsOfOrder: jest.fn(async () => [] as { id: string; status: string; supplierHandoffId: string | null }[]),
    boxWorkRefusal: jest.fn(async () => null as { code: string; message: string } | null),
  };
  const salesOrders = { cancellableQuantities: jest.fn(async () => new Map([['line-id', 1]])) };
  const composition = {
    boxesOfLines: jest.fn(async () => new Map()),
    linesInSupplierShipment: jest.fn(async () => new Set<string>()),
  };
  const checkpoints = { check: jest.fn(() => true) };
  const reader = new OrderActionReadinessReader(
    db as never,
    targets as never,
    salesOrders as never,
    checkpoints as never,
    composition as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    targets.actionReadinessBase.mockResolvedValue({
      status: 'delivered',
      hasLines: true,
      lineIds: ['line-id'],
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    targets.liveShipmentsOfOrder.mockResolvedValue([]);
    salesOrders.cancellableQuantities.mockResolvedValue(new Map([['line-id', 1]]));
    jest.mocked(purchasedRemainingByLine).mockResolvedValue(new Map([['line-id', 2]]));
    checkpoints.check.mockReturnValue(true);
    composition.boxesOfLines.mockResolvedValue(new Map());
    composition.linesInSupplierShipment.mockResolvedValue(new Set());
    targets.boxWorkRefusal.mockResolvedValue(null);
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

  it('모든 상품 줄이 이미 나간 상자에 담겼으면 상품 바꾸기를 막는다', async () => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        ['line-id', [{ shipmentId: 'shipped-box', status: 'shipped', batchId: null, hasActiveWaybill: false }]],
      ]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition).toMatchObject({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_DISPATCHED',
    });
    expect(composition.boxesOfLines).toHaveBeenCalledWith(tx, ['line-id']);
  });

  it.each(['shipped', 'in_transit', 'delivered'])('나간 상자 %s 는 되돌리기 안내를 하지 않는다', async (status) => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([['line-id', [{ shipmentId: 'sent-box', status, batchId: null, hasActiveWaybill: false }]]]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_DISPATCHED');
  });

  it('나간 상자와 planned 상자가 다른 줄에 있으면 줄 순서에 관계없이 고칠 수 있는 planned 이유를 보인다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['planned-line', 'sent-line'],
      cancelLineIds: ['planned-line', 'sent-line'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        ['planned-line', [{ shipmentId: 'planned-box', status: 'planned', batchId: null, hasActiveWaybill: false }]],
        ['sent-line', [{ shipmentId: 'sent-box', status: 'shipped', batchId: null, hasActiveWaybill: false }]],
      ]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_NOT_DRAFT');

    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['sent-line', 'planned-line'],
      cancelLineIds: ['sent-line', 'planned-line'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });

    const reversed = await reader.read('order-id', actor);

    expect(reversed.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
  });

  it('한 줄이 나간 상자와 planned 상자에 함께 있으면 나간 이유를 보인다', async () => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        [
          'line-id',
          [
            { shipmentId: 'planned-box', status: 'planned', batchId: null, hasActiveWaybill: false },
            { shipmentId: 'sent-box', status: 'shipped', batchId: null, hasActiveWaybill: false },
          ],
        ],
      ]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_DISPATCHED');
  });

  it.each(['failed', 'recovery_required'])('%s 상자에는 빼기를 안내하지 않는다', async (status) => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([['line-id', [{ shipmentId: 'unavailable-box', status, batchId: null, hasActiveWaybill: false }]]]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_UNAVAILABLE');
  });

  it('작업 중 이유는 recovery_required, 입점사, 나간 상자보다 먼저 보인다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['sent', 'supplier', 'recovery', 'work'],
      cancelLineIds: ['sent', 'supplier', 'recovery', 'work'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        ['sent', [{ shipmentId: 'sent-box', status: 'shipped', batchId: null, hasActiveWaybill: false }]],
        [
          'recovery',
          [{ shipmentId: 'recovery-box', status: 'recovery_required', batchId: null, hasActiveWaybill: false }],
        ],
        ['work', [{ shipmentId: 'work-box', status: 'draft', batchId: null, hasActiveWaybill: false }]],
      ]),
    );
    composition.linesInSupplierShipment.mockResolvedValue(new Set(['supplier']));
    targets.boxWorkRefusal.mockResolvedValue({ code: 'ORDER_EDIT_BOX_IN_WORK', message: '작업 중입니다' });

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_IN_WORK');
  });

  it.each(['failed', 'recovery_required'])('%s 이유는 입점사와 나간 상자보다 먼저 보인다', async (status) => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['sent', 'supplier', 'recovery'],
      cancelLineIds: ['sent', 'supplier', 'recovery'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        ['sent', [{ shipmentId: 'sent-box', status: 'shipped', batchId: null, hasActiveWaybill: false }]],
        [
          'recovery',
          [{ shipmentId: 'recovery-box', status, batchId: null, hasActiveWaybill: false }],
        ],
      ]),
    );
    composition.linesInSupplierShipment.mockResolvedValue(new Set(['supplier']));

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_UNAVAILABLE');
  });

  it.each([
    { batchId: 'batch-id', hasActiveWaybill: false },
    { batchId: null, hasActiveWaybill: true },
  ])('작성 중이어도 배치·송장에 묶인 상자는 기존 사유를 유지한다: %j', async (work) => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([['line-id', [{ shipmentId: 'draft-box', status: 'draft', ...work }]]]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
  });

  it('모든 상품 줄이 입점사 상자에 있으면 상품 바꾸기를 막는다', async () => {
    composition.linesInSupplierShipment.mockResolvedValue(new Set(['line-id']));

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition).toMatchObject({ state: 'blocked', reasonCode: 'ORDER_EDIT_BLOCKED' });
  });

  it('작성 중 상자라도 살아 있는 송장이 있으면 상품 바꾸기를 막는다', async () => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([['line-id', [{ shipmentId: 'draft-box', status: 'draft', batchId: null, hasActiveWaybill: true }]]]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.reasonCode).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
  });

  it('집품이 남은 상자의 거절 문구를 미리보기 그대로 돌려준다', async () => {
    composition.boxesOfLines.mockResolvedValue(
      new Map([['line-id', [{ shipmentId: 'draft-box', status: 'draft', batchId: null, hasActiveWaybill: false }]]]),
    );
    targets.boxWorkRefusal.mockResolvedValue({
      code: 'ORDER_EDIT_BOX_IN_WORK',
      message: '집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요',
    });

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition).toMatchObject({
      state: 'blocked',
      reasonCode: 'ORDER_EDIT_BOX_IN_WORK',
      reasonMessage: '집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요',
    });
  });

  it('막힌 상자와 함께 바꿀 수 있는 줄이 하나라도 있으면 상품 바꾸기를 연다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['blocked-line', 'open-line'],
      cancelLineIds: ['blocked-line', 'open-line'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 1,
    });
    composition.boxesOfLines.mockResolvedValue(
      new Map([
        ['blocked-line', [{ shipmentId: 'shipped-box', status: 'shipped', batchId: null, hasActiveWaybill: false }]],
      ]),
    );

    const result = await reader.read('order-id', actor);

    expect(result.actions.line_composition.state).toBe('can_start');
  });

  it('수령인 상자가 없고 창고 출고주문이 없으면 입력 전 거절 사유를 준다', async () => {
    targets.actionReadinessBase.mockResolvedValue({
      status: 'paid',
      hasLines: true,
      lineIds: ['line-id'],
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
    expect(composition.boxesOfLines).not.toHaveBeenCalled();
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
      lineIds: ['line-id'],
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
      lineIds: ['line-id'],
      cancelLineIds: ['line-id'],
      fulfillmentOrderId: 'fulfillment-id',
      fulfillmentWarehouseId: 'warehouse-id',
      fulfillmentOrderCount: 2,
    });

    const result = await reader.read('order-id', actor);

    expect(result.actions.send_extra).toMatchObject({ state: 'blocked', reasonCode: 'SEND_EXTRA_MULTI_FO' });
  });
});
