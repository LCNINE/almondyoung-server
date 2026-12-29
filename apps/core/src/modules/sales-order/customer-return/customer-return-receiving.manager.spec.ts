import { ConflictError } from '@app/shared';
import type { PublisherFor } from '@app/events';
import type { CHANNEL_ORDERS_COMMAND_STREAM, CORE_ORDER_STREAM } from '@packages/event-contracts/streams';
import type { InventoryCommandService } from '../../inventory/core/services/inventory-command.service';
import { dbDouble, doubleOf, queryDouble } from './__support__/doubles';
import type { CustomerExchangeReleaser } from './customer-exchange.releaser';
import { CustomerReturnReceivingManager } from './customer-return-receiving.manager';
import type { CustomerReturnReader, CustomerReturnView } from './customer-return.reader';

jest.mock('../common/claim-progress', () => ({ enqueueSalesOrderClaimProgress: jest.fn() }));
jest.mock('./customer-return-transition', () => ({ transitionCustomerReturn: jest.fn().mockResolvedValue(true) }));

describe('CustomerReturnReceivingManager.recordArrival', () => {
  const inspection = [{ customerReturnItemId: 'item_1', accepted: 1, rejected: 0, held: 1 }];
  const input = {
    customerReturnId: 'cr_1',
    warehouseId: 'w_1',
    items: [{ customerReturnItemId: 'item_1', quantity: 2, knownArrivedQty: 0 }],
    idempotencyKey: 'key_1',
    actorId: 'u_1',
  };
  const recorded = { idempotencyKey: 'key_1:item_1', customerReturnItemId: 'item_1', quantity: 2 };

  function wire(state: { status: string; recorded?: unknown[]; arrivedQty?: number }) {
    const reads = [
      [{ id: 'cr_1', salesOrderId: 'so_1', status: state.status, warehouseId: null, csResolution: null }],
      [{ id: 'item_1', skuId: 'sku_1', expectedQty: 4 }],
      state.recorded ?? [],
      state.arrivedQty ? [{ itemId: 'item_1', qty: state.arrivedQty }] : [],
    ];
    const trx = {
      select: jest.fn(() => queryDouble(reads.shift())),
      execute: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ customer_return_id: 'cr_1', supplier_id: null, warehouse_id: 'w_1' }])
        .mockResolvedValueOnce([{ sales_order_id: 'so_1', warehouse_id: 'w_1' }]),
      insert: jest.fn(() => queryDouble([{ id: 'arrival_1' }])),
      update: jest.fn(() => queryDouble([])),
    };
    const returnReceive = jest.fn().mockResolvedValue({ eventId: 'event_1' });
    const manager = new CustomerReturnReceivingManager(
      dbDouble(trx),
      doubleOf<CustomerReturnReader>({ findById: jest.fn().mockResolvedValue({ status: 'arrived' }) }),
      doubleOf<InventoryCommandService>({ returnReceive }),
      doubleOf<PublisherFor<typeof CORE_ORDER_STREAM>>({}),
      doubleOf<PublisherFor<typeof CHANNEL_ORDERS_COMMAND_STREAM>>({}),
      doubleOf<CustomerExchangeReleaser>({}),
    );
    const inspect = jest
      .spyOn(manager, 'recordInspection')
      .mockResolvedValue(doubleOf<CustomerReturnView>({ status: 'held' }));

    return { manager, trx, returnReceive, inspect };
  }

  it('화면이 알던 수량과 다르면 아무것도 쓰지 않는다', async () => {
    const { manager, trx, returnReceive } = wire({ status: 'arrived', arrivedQty: 2 });

    await expect(manager.recordArrival(input)).rejects.toThrow('그사이 도착 수량이 바뀌었습니다. 다시 확인해 주세요.');
    expect(trx.insert).not.toHaveBeenCalled();
    expect(returnReceive).not.toHaveBeenCalled();
  });

  it('적힌 키의 재전송은 그사이 수량이 바뀌었어도 다시 쓰지 않고 돌려준다', async () => {
    const { manager, trx } = wire({ status: 'arrived', arrivedQty: 3, recorded: [recorded] });

    expect(await manager.recordArrival(input)).toEqual({ status: 'arrived' });
    expect(trx.insert).not.toHaveBeenCalled();
  });

  it('검수 결과가 있으면 도착을 적고 같은 트랜잭션에서 검수한다', async () => {
    const { manager, trx, inspect } = wire({ status: 'expected' });

    expect(await manager.recordArrival({ ...input, inspection })).toEqual({ status: 'held' });
    expect(trx.insert).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenCalledWith({ customerReturnId: 'cr_1', items: inspection, actorId: 'u_1' }, trx);
  });

  it('검수가 거절되면 도착 요청도 거절해 트랜잭션을 되돌린다', async () => {
    const { manager, inspect } = wire({ status: 'expected' });
    inspect.mockRejectedValue(new ConflictError('검수할 수 없습니다'));

    await expect(manager.recordArrival({ ...input, inspection })).rejects.toThrow('검수할 수 없습니다');
  });

  it.each(['inspected', 'held', 'refund_pending', 'settled'])(
    '응답이 끊긴 뒤 %s 가 된 반품은 적힌 키면 검수 결과만 대조한다',
    async (status) => {
      const { manager, trx, inspect } = wire({ status, recorded: [recorded] });

      await manager.recordArrival({ ...input, inspection });

      expect(inspect).toHaveBeenCalledTimes(1);
      expect(trx.insert).not.toHaveBeenCalled();
    },
  );

  it('검수가 끝난 반품은 모르는 키나 검수 없는 요청을 받지 않는다', async () => {
    const unknownKey = wire({ status: 'settled' });
    await expect(unknownKey.manager.recordArrival({ ...input, inspection })).rejects.toThrow(ConflictError);
    expect(unknownKey.inspect).not.toHaveBeenCalled();

    const arrivalOnly = wire({ status: 'settled', recorded: [recorded] });
    await expect(arrivalOnly.manager.recordArrival(input)).rejects.toThrow(ConflictError);
  });
});
