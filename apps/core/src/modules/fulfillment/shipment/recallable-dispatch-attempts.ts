import { and, desc, eq, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';

// 발송 되돌리기가 받아 주는 조건과 같다 — 입점사 상자는 택배사 인수·배송 추적을 보지 않는다
export async function recallableDispatchAttempts(tx: DbTx, shipmentIds: string[]): Promise<Map<string, string>> {
  const A = wmsTables.dispatchAttempts;
  const T = wmsTables.shipmentTracking;
  const S = wmsTables.shipments;
  const W = wmsTables.waybills;
  const rows = await tx
    .selectDistinctOn([A.shipmentId], { shipmentId: A.shipmentId, id: A.id })
    .from(A)
    .innerJoin(S, eq(S.id, A.shipmentId))
    .innerJoin(W, and(eq(W.shipmentId, A.shipmentId), eq(W.status, 'used')))
    .where(
      and(
        inArray(A.shipmentId, shipmentIds),
        eq(S.status, 'shipped'),
        eq(A.status, 'dispatched'),
        isNotNull(A.waybillId),
        or(
          eq(A.kind, 'supplier'),
          and(
            isNull(A.carrierAcceptedAt),
            notExists(
              tx
                .select({ x: sql`1` })
                .from(T)
                .where(and(eq(T.dispatchAttemptId, A.id), inArray(T.status, ['in_transit', 'delivered']))),
            ),
          ),
        ),
      ),
    )
    .orderBy(A.shipmentId, desc(A.attemptNo));

  return new Map(rows.map((row) => [row.shipmentId, row.id]));
}
