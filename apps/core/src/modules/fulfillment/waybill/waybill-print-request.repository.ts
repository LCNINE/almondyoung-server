import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { DbTx, wmsTables, type WaybillPrintRequest } from '../../inventory/schema/inventory.schema';
import { WAYBILL_TERMINAL_STATUSES } from './waybill.constants';

const R = wmsTables.waybillPrintRequests;
const S = wmsTables.shipments;
const W = wmsTables.waybills;

export type PrintRequestView = WaybillPrintRequest & { trackingNo: string | null };

const activeWaybill = and(eq(W.shipmentId, R.shipmentId), notInArray(W.status, [...WAYBILL_TERMINAL_STATUSES]));

@Injectable()
export class WaybillPrintRequestRepository {
  async warehouseOf(trx: DbTx, shipmentId: string): Promise<{ warehouseId: string | null } | null> {
    const [row] = await trx.select({ warehouseId: S.warehouseId }).from(S).where(eq(S.id, shipmentId)).limit(1);
    return row ?? null;
  }

  /** 같은 키도, 상자에 열린 요청도 없을 때만 넣는다 — 두 번 눌러도 한 건이다. */
  async insertIfNoneOpen(
    trx: DbTx,
    row: { shipmentId: string; requestKey: string; requestedBy: string },
  ): Promise<void> {
    await trx.insert(R).values(row).onConflictDoNothing();
  }

  async byKey(trx: DbTx, requestKey: string): Promise<PrintRequestView | null> {
    const [row] = await this.views(trx).where(eq(R.requestKey, requestKey)).limit(1);
    return row ? { ...row.request, trackingNo: row.trackingNo } : null;
  }

  async openOf(trx: DbTx, shipmentId: string): Promise<PrintRequestView | null> {
    const [row] = await this.views(trx)
      .where(and(eq(R.shipmentId, shipmentId), isNull(R.outcome)))
      .limit(1);
    return row ? { ...row.request, trackingNo: row.trackingNo } : null;
  }

  async lock(trx: DbTx, id: string): Promise<WaybillPrintRequest | null> {
    const [row] = await trx.select().from(R).where(eq(R.id, id)).limit(1).for('update');
    return row ?? null;
  }

  async update(
    trx: DbTx,
    id: string,
    set: Partial<
      Pick<WaybillPrintRequest, 'attempts' | 'lastAttemptBy' | 'lastAttemptAt' | 'outcome' | 'closedBy' | 'closedAt'>
    >,
  ): Promise<void> {
    await trx.update(R).set(set).where(eq(R.id, id));
  }

  async byId(trx: DbTx, id: string): Promise<PrintRequestView | null> {
    const [row] = await this.views(trx).where(eq(R.id, id)).limit(1);
    return row ? { ...row.request, trackingNo: row.trackingNo } : null;
  }

  async openByWarehouse(trx: DbTx, warehouseId: string): Promise<PrintRequestView[]> {
    const rows = await this.views(trx)
      .innerJoin(S, eq(S.id, R.shipmentId))
      .where(and(eq(S.warehouseId, warehouseId), isNull(R.outcome)))
      .orderBy(asc(R.requestedAt), asc(R.id));
    return rows.map((row) => ({ ...row.request, trackingNo: row.trackingNo }));
  }

  /** 상자마다 가장 최근 요청 하나. */
  async latestByShipments(trx: DbTx, shipmentIds: readonly string[]): Promise<PrintRequestView[]> {
    const rows = await trx
      .selectDistinctOn([R.shipmentId], { request: R, trackingNo: W.trackingNo })
      .from(R)
      .leftJoin(W, activeWaybill)
      .where(inArray(R.shipmentId, [...shipmentIds]))
      .orderBy(R.shipmentId, desc(R.requestedAt), desc(R.id));
    return rows.map((row) => ({ ...row.request, trackingNo: row.trackingNo }));
  }

  private views(trx: DbTx) {
    return trx.select({ request: R, trackingNo: W.trackingNo }).from(R).leftJoin(W, activeWaybill).$dynamic();
  }
}
