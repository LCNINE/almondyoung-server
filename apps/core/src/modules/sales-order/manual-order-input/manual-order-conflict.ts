import { eq } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadDayRounds } from './order-inputs.reader';
import { kstHourKey, numberRounds, roundOf } from './order-inputs.rules';
import { manualOrderNumberConflictMessage } from '../services/manual-sales-order';

const V = wmsTables.manualOrderVendors;
const B = wmsTables.manualOrderInputBatches;

export type ManualOrderConflict = {
  orderNo: string;
  vendorName: string | null;
  round: number | null;
  createdBy: string | null;
  createdAt: string;
};

type ExistingManualOrder = {
  channelOrderId: string;
  displayOrderNo: string | null;
  salesChannel: string;
  manualVendorId: string | null;
  manualInputBatchId: string | null;
  createdAt: Date;
};

// 고객 정보는 싣지 않는다 — 누가(작업자 id)·언제·몇 차로 넣었는지만
export async function describeManualOrderConflict(
  tx: DbTx,
  existing: ExistingManualOrder,
): Promise<ManualOrderConflict> {
  const batch = existing.manualInputBatchId
    ? ((
        await tx
          .select({ createdBy: B.createdBy, createdAt: B.createdAt })
          .from(B)
          .where(eq(B.id, existing.manualInputBatchId))
          .limit(1)
      )[0] ?? null)
    : null;
  const vendor = existing.manualVendorId
    ? ((await tx.select({ name: V.name }).from(V).where(eq(V.id, existing.manualVendorId)).limit(1))[0] ?? null)
    : null;
  const at = batch?.createdAt ?? existing.createdAt;
  const rounds = numberRounds(await loadDayRounds(tx, kstHourKey(at).slice(0, 10)), {});

  return {
    orderNo: existing.displayOrderNo ?? existing.channelOrderId,
    vendorName: vendor?.name ?? null,
    round: roundOf(rounds, {
      batchId: existing.manualInputBatchId,
      channel: existing.salesChannel,
      vendorId: existing.manualVendorId,
      createdAt: existing.createdAt,
    }),
    createdBy: batch?.createdBy ?? null,
    createdAt: at.toISOString(),
  };
}

// 먼저 넣은 주문을 읽지 못해도 겹침은 그대로 알린다
export function manualOrderConflictError(channelOrderId: string, conflict: ManualOrderConflict | null): ConflictError {
  return new ConflictError(
    manualOrderNumberConflictMessage(channelOrderId),
    conflict ? { manualOrderConflict: conflict } : undefined,
  );
}
