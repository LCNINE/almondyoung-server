import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { OrderWorkViewController } from './order-work-view.controller';

function routePermissions(name: 'workView' | 'csCaseCounts'): unknown {
  const handler: unknown = Object.getOwnPropertyDescriptor(OrderWorkViewController.prototype, name)?.value;
  if (typeof handler !== 'function') throw new Error(`Route handler is missing: ${name}`);
  return Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler);
}

describe('OrderWorkViewController', () => {
  const ids = ['11111111-1111-4111-8111-111111111111'];
  const work = {
    orders: [{ salesOrderId: ids[0], csRecords: [{ key: 'case-one', note: 'case note' }] }],
  };
  const service = { forOrders: jest.fn().mockResolvedValue(work) };
  const caseCounts = { forOrders: jest.fn().mockResolvedValue({ [ids[0]]: 2 }) };
  const controller = new OrderWorkViewController(service as never, caseCounts as never);

  beforeEach(() => {
    service.forOrders.mockClear();
    caseCounts.forOrders.mockClear();
  });

  it('기존 work-view의 CS 기록을 바꾸지 않는다', async () => {
    await expect(controller.workView({ salesOrderIds: ids })).resolves.toEqual(work);
    expect(service.forOrders).toHaveBeenCalledWith(ids);
    expect(routePermissions('workView')).toEqual(['order.order.read']);
  });

  it('CS 건수 조회는 CS 문의 조회 권한을 요구하고 한 번에 읽는다', async () => {
    expect(routePermissions('csCaseCounts')).toEqual(['cs.inquiry.read']);
    await expect(controller.csCaseCounts({ salesOrderIds: ids })).resolves.toEqual({ counts: { [ids[0]]: 2 } });
    expect(caseCounts.forOrders).toHaveBeenCalledTimes(1);
    expect(caseCounts.forOrders).toHaveBeenCalledWith(ids);
  });
});
