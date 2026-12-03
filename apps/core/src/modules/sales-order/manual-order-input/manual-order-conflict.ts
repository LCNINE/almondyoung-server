import { and, eq } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadDayRounds } from './order-inputs.reader';
import { kstHourKey, numberRounds, roundOf } from './order-inputs.rules';
import { MANUAL_ORDER_SALES_CHANNEL, manualOrderNumberConflictMessage } from '../services/manual-sales-order';
import type { CreateSalesOrderDto } from '../dto/create-sales-order.dto';
import { manualVendorChannelOrderId, resolveManualOrderOrigin } from './manual-order-origin';

const V = wmsTables.manualOrderVendors;
const B = wmsTables.manualOrderInputBatches;

export type ManualOrderConflict = {
  orderNo: string;
  vendorName: string | null;
  round: number | null;
  createdByName: string | null;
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

// 저장된 작업자 이름은 출처가 없어 로그인 ID와 구분할 수 없다 — 언제·몇 차로 넣었는지만
export async function describeManualOrderConflict(
  tx: DbTx,
  existing: ExistingManualOrder,
): Promise<ManualOrderConflict> {
  const batchRows = existing.manualInputBatchId
    ? await tx.select({ createdAt: B.createdAt }).from(B).where(eq(B.id, existing.manualInputBatchId)).limit(1)
    : [];

  const vendor = existing.manualVendorId
    ? ((await tx.select({ name: V.name }).from(V).where(eq(V.id, existing.manualVendorId)).limit(1))[0] ?? null)
    : null;

  const at = batchRows[0]?.createdAt ?? existing.createdAt;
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
    createdByName: null,
    createdAt: at.toISOString(),
  };
}

// 먼저 넣은 주문을 읽지 못해도 겹침은 그대로 알린다 — 상세만 빠진다
export async function manualOrderConflictError(
  channelOrderId: string,
  find: () => Promise<ManualOrderConflict | null>,
): Promise<ConflictError> {
  const conflict = await find().catch(() => null);

  return new ConflictError(
    manualOrderNumberConflictMessage(channelOrderId),
    conflict ? { manualOrderConflict: conflict } : undefined,
  );
}

// 같은 번호를 동시에 저장해 유일 제약에 걸렸을 때 — 트랜잭션이 되돌려졌으니 먼저 저장된 주문을 새로 읽는다
export async function findManualOrderConflict(tx: DbTx, dto: CreateSalesOrderDto): Promise<ManualOrderConflict | null> {
  const origin = await resolveManualOrderOrigin(tx, dto).catch(() => null);
  const channelOrderId = origin ? manualVendorChannelOrderId(origin) : dto.channelOrderId;
  const [existing] = await tx
    .select({
      channelOrderId: wmsTables.salesOrders.channelOrderId,
      displayOrderNo: wmsTables.salesOrders.displayOrderNo,
      salesChannel: wmsTables.salesOrders.salesChannel,
      manualVendorId: wmsTables.salesOrders.manualVendorId,
      manualInputBatchId: wmsTables.salesOrders.manualInputBatchId,
      createdAt: wmsTables.salesOrders.createdAt,
    })
    .from(wmsTables.salesOrders)
    .where(
      and(
        eq(wmsTables.salesOrders.salesChannel, MANUAL_ORDER_SALES_CHANNEL),
        eq(wmsTables.salesOrders.channelOrderId, channelOrderId),
      ),
    )
    .limit(1);

  return existing ? describeManualOrderConflict(tx, existing) : null;
}
