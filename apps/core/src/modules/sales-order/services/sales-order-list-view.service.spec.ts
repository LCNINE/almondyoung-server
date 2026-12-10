import { BadRequestError } from '@app/shared';
import type { DbService } from '@app/db';
import type { wmsSchema } from '../../inventory/schema/inventory.schema';
import type { OrderWorkViewReader } from '../order-work-view/order-work-view.reader';
import type { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import type { SalesOrderDetailExtrasReader } from './sales-order-detail-extras.reader';
import type { SalesOrdersService } from './sales-orders.service';
import { SalesOrderListViewService } from './sales-order-list-view.service';

const page = (ids: string[]) => ({
  data: ids.map((id) => ({ id, lines: [{ id: `${id}-l`, salesOrderId: id }] })),
  total: ids.length,
  lineTotal: ids.length,
  page: 1,
  limit: 50,
  totalPages: 1,
});

const cancelRow = (salesOrderId: string, status = 'requested') => ({
  id: `cr-${salesOrderId}`,
  salesOrderId,
  status,
  createdAt: new Date('2026-12-03T00:00:00Z'),
  metadata: {
    salesChannel: 'medusa',
    externalOrderId: 'order_1',
    request: {
      kind: 'cancel',
      scope: 'full',
      requestedBy: 'admin:u1',
      sourceKey: 'k1',
      command: {
        requestId: 'r1',
        salesChannel: 'medusa',
        externalOrderId: 'order_1',
        scope: 'full',
        lines: [],
        requestedBy: 'operator',
        requestedAt: '2026-12-03T00:00:00.000Z',
      },
    },
  },
  deltas: [],
});

function setup(ids: string[]) {
  const db = { run: jest.fn((fn: (trx: unknown) => unknown) => fn('trx')) };
  const sales = { list: jest.fn().mockResolvedValue(page(ids)) };
  const extras = {
    cancelRequests: jest.fn().mockResolvedValue(new Map([['o1', cancelRow('o1')]])),
    warehouseCancelPending: jest.fn().mockResolvedValue(new Map([['o1-l', 2]])),
    refundLinks: jest.fn().mockResolvedValue(new Map([['o1', [{ id: 'rl', relationName: 'r' }]]])),
  };
  const works = [{ salesOrderId: 'o1', boxes: [] }];
  const workView = { forOrders: jest.fn().mockResolvedValue(works) };
  const service = new SalesOrderListViewService(
    db as unknown as DbService<typeof wmsSchema>,
    sales as unknown as SalesOrdersService,
    extras as unknown as SalesOrderDetailExtrasReader,
    workView as unknown as OrderWorkViewReader,
  );

  return { service, sales, extras, workView, works };
}

const query = (q: Partial<SalesOrderFilterDto>) => ({ limit: 50, offset: 0, ...q }) as SalesOrderFilterDto;

it('include 가 없으면 목록을 그대로 준다', async () => {
  const { service, extras, workView } = setup(['o1']);

  await expect(service.list(query({}))).resolves.toEqual(page(['o1']));
  expect(extras.cancelRequests).not.toHaveBeenCalled();
  expect(workView.forOrders).not.toHaveBeenCalled();
});

it('include=detail,work 면 상세 전용 값과 상자 정보를 싣고 모르는 값은 무시한다', async () => {
  const { service, works } = setup(['o1', 'o2']);

  const result = await service.list(query({ include: 'detail, work,foo' }));

  expect(result.works).toBe(works);
  expect(result.data[0]).toMatchObject({
    cancelRequest: { id: 'cr-o1', status: 'requested' },
    refundLinks: [{ id: 'rl', relationName: 'r' }],
  });
  expect(result.data[0].lines[0]).toEqual(expect.objectContaining({ warehouseCancelPendingQty: 2 }));
  expect(result.data[1]).toEqual(expect.objectContaining({ cancelRequest: null, refundLinks: [] }));
  expect(result.data[1].lines[0]).toEqual(expect.objectContaining({ warehouseCancelPendingQty: 0 }));
});

it('읽을 수 없는 취소 요청 행은 그 주문만 null 로 둔다', async () => {
  const { service, extras } = setup(['o1']);
  extras.cancelRequests.mockResolvedValue(new Map([['o1', cancelRow('o1', 'weird')]]));

  const result = await service.list(query({ include: 'detail' }));

  expect(result.data[0]).toEqual(expect.objectContaining({ cancelRequest: null }));
});

it('include 에 work 가 있고 limit 이 100 을 넘으면 거절한다', async () => {
  const { service } = setup(['o1']);

  await expect(service.list(query({ include: 'work', limit: 101 }))).rejects.toBeInstanceOf(BadRequestError);
});

it('빈 페이지면 더 읽지 않고 works 를 빈 배열로 준다', async () => {
  const { service, extras, workView } = setup([]);

  const result = await service.list(query({ include: 'detail,work' }));

  expect(result.works).toEqual([]);
  expect(extras.cancelRequests).not.toHaveBeenCalled();
  expect(workView.forOrders).not.toHaveBeenCalled();
});

it('같은 트랜잭션으로 목록과 상자 정보를 읽는다', async () => {
  const { service, sales, workView } = setup(['o1']);

  await service.list(query({ include: 'work' }));

  expect(sales.list).toHaveBeenCalledWith(expect.anything(), 'trx', 'exclude');
  expect(workView.forOrders).toHaveBeenCalledWith(['o1'], 'trx');
});

it('검색 권한 범위를 상세·상자 조회와 같은 목록 쿼리에 전달한다', async () => {
  const { service, sales } = setup(['o1']);

  await service.list(query({ include: 'detail,work', keyword: 'synthetic' }), 'exclude');

  expect(sales.list).toHaveBeenCalledWith(expect.anything(), 'trx', 'exclude');
});
