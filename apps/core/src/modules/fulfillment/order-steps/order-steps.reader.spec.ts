import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { DbService } from '@app/db';
import type { ProductMatchingService } from '../../product-matching/services/product-matching.service';
import type { wmsSchema } from '../../inventory/schema/inventory.schema';
import { OrderStepsReader, kstDateKey } from './order-steps.reader';

function makeTx(openBatches: number) {
  const where = jest.fn<Promise<{ openBatches: number }[]>, [unknown]>().mockResolvedValue([{ openBatches }]);
  const from = jest.fn().mockReturnValue({ where });
  const select = jest.fn().mockReturnValue({ from });

  return { tx: { select }, where };
}

describe('OrderStepsReader', () => {
  it('자동매칭은 오늘 KST 주문 중 재고 연결 안 된 상품을, 출고는 끝나지 않은 차수를 센다', async () => {
    const { tx, where } = makeTx(2);
    const db = { run: (fn: (trx: unknown) => unknown) => fn(tx) } as unknown as DbService<typeof wmsSchema>;
    const countOrderLineGroups = jest.fn().mockResolvedValue(5);
    const matching = { countOrderLineGroups } as unknown as ProductMatchingService;
    const reader = new OrderStepsReader(db, matching);

    const result = await reader.remaining(new Date('2026-12-01T16:30:00.000Z'));

    expect(result).toEqual({ matching: 5, outboundBatches: 2 });
    expect(countOrderLineGroups).toHaveBeenCalledWith(
      { excludeMatched: true, startDate: '2026-12-02', endDate: '2026-12-02' },
      tx,
    );

    const whereSql = new PgDialect().sqlToQuery(sql`${where.mock.calls[0][0]}`);

    expect(whereSql.sql).toContain('"outbound_batches"."status" in');
    expect(whereSql.params).toEqual(['created', 'picking']);
  });

  it('KST 자정 직전과 직후의 날짜가 갈린다', () => {
    expect(kstDateKey(new Date('2026-12-01T14:59:59.000Z'))).toBe('2026-12-01');
    expect(kstDateKey(new Date('2026-12-01T15:00:00.000Z'))).toBe('2026-12-02');
  });
});
