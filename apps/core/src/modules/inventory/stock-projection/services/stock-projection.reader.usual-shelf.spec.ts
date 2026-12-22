import { DbService } from '@app/db';
import { wmsSchema } from '../../schema/inventory.schema';
import { readUsualShelfCode } from '../../core/services/usual-shelf';
import { StockProjectionReader } from './stock-projection.reader';

jest.mock('../../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../../core/services/usual-shelf'),
  readUsualShelfCode: jest.fn().mockResolvedValue('Z-02-09'),
}));

it('이 창고에 재고 기록이 없는 상품도 정해진 선반을 싣는다', async () => {
  const empty = () => Promise.resolve([]);
  const query = { leftJoin: () => query, where: () => ({ limit: empty, orderBy: empty }) };
  const trx = { select: () => ({ from: () => query }) };
  const dbService = { run: (fn: (tx: typeof trx) => unknown) => fn(trx) } as unknown as DbService<typeof wmsSchema>;

  const result = await new StockProjectionReader(dbService, {} as never).getBySkuAndWarehouse('sku', 'warehouse');

  expect(result).toEqual({ summary: null, details: [], usualShelfCode: 'Z-02-09' });
  expect(readUsualShelfCode).toHaveBeenCalledWith(trx, 'sku', 'warehouse');
});
