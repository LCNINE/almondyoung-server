import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, asc, count, eq, gte, isNull, lt, min, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { MANUAL_ORDER_SALES_CHANNEL } from '../services/manual-sales-order';
import { kstDayRange } from '../utils/kst-date.util';
import { OrderInputRoundDto, OrderInputRoundsQueryDto, OrderInputSummaryDto } from './order-inputs.dto';
import { buildOrderInputSummary, numberRounds } from './order-inputs.rules';

const SO = wmsTables.salesOrders;
const V = wmsTables.manualOrderVendors;
const B = wmsTables.manualOrderInputBatches;

const amountSum = sql<number>`coalesce(sum(${SO.totalAmount}), 0)`.mapWith(Number);

type RoundRow = Omit<OrderInputRoundDto, 'round'>;

@Injectable()
export class OrderInputsReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async rounds(query: OrderInputRoundsQueryDto, tx?: DbTx): Promise<OrderInputRoundDto[]> {
    return this.dbService.run(async (trx) => {
      const [excel, hourly] = await Promise.all([
        this.excelRounds(trx, query.date),
        this.hourlyRounds(trx, query.date),
      ]);

      return numberRounds([...excel, ...hourly], query);
    }, tx);
  }

  async summary(date: string, tx?: DbTx): Promise<OrderInputSummaryDto> {
    return this.dbService.run(async (trx) => {
      const { start, endExclusive } = kstDayRange(date);
      const [rows, vendors] = await Promise.all([
        trx
          .select({
            channel: SO.salesChannel,
            vendorId: SO.manualVendorId,
            orderCount: count(),
            amount: amountSum,
          })
          .from(SO)
          .where(and(gte(SO.orderDate, start), lt(SO.orderDate, endExclusive)))
          .groupBy(SO.salesChannel, SO.manualVendorId),
        trx
          .select({ id: V.id, name: V.name, isActive: V.isActive })
          .from(V)
          .orderBy(asc(V.sortOrder), asc(V.name), asc(V.id)),
      ]);

      return buildOrderInputSummary(date, rows, vendors);
    }, tx);
  }

  private async excelRounds(tx: DbTx, date: string): Promise<RoundRow[]> {
    const { start, endExclusive } = kstDayRange(date);
    const rows = await tx
      .select({
        at: B.createdAt,
        vendorId: B.vendorId,
        vendorName: V.name,
        batchId: B.id,
        fileName: B.fileName,
        totalCount: B.totalCount,
        createdBy: B.createdBy,
        orderCount: count(SO.id),
        amount: amountSum,
      })
      .from(B)
      .innerJoin(V, eq(V.id, B.vendorId))
      .leftJoin(SO, eq(SO.manualInputBatchId, B.id))
      .where(and(gte(B.createdAt, start), lt(B.createdAt, endExclusive)))
      .groupBy(B.id, V.id);

    return rows.map((row) => ({ ...row, kind: 'excel' as const, channel: MANUAL_ORDER_SALES_CHANNEL }));
  }

  private async hourlyRounds(tx: DbTx, date: string): Promise<RoundRow[]> {
    const { start, endExclusive } = kstDayRange(date);
    const rows = await tx
      .select({
        at: min(SO.createdAt),
        channel: SO.salesChannel,
        vendorId: SO.manualVendorId,
        vendorName: V.name,
        orderCount: count(),
        amount: amountSum,
      })
      .from(SO)
      .leftJoin(V, eq(V.id, SO.manualVendorId))
      .where(and(gte(SO.createdAt, start), lt(SO.createdAt, endExclusive), isNull(SO.manualInputBatchId)))
      .groupBy(SO.salesChannel, SO.manualVendorId, V.name, sql`date_trunc('hour', ${SO.createdAt}, 'Asia/Seoul')`);

    return rows.flatMap(({ at, ...row }) =>
      at === null
        ? []
        : [
            {
              ...row,
              at,
              kind: row.channel === MANUAL_ORDER_SALES_CHANNEL ? ('direct' as const) : ('channel' as const),
              batchId: null,
              fileName: null,
              totalCount: null,
              createdBy: null,
            },
          ],
    );
  }
}
