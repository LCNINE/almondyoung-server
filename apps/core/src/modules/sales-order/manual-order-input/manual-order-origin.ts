import { BadRequestError } from '@app/shared';
import { eq, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import type { CreateSalesOrderDto } from '../dto/create-sales-order.dto';

const V = wmsTables.manualOrderVendors;
const B = wmsTables.manualOrderInputBatches;
const MAX_ORDER_NO_LENGTH = 64;

export interface ManualOrderOrigin {
  vendorId: string;
  vendorName: string;
  batchId: string | null;
  orderNo: string;
}

export async function assertActiveManualVendor(tx: DbTx, vendorId: string): Promise<{ id: string; name: string }> {
  const [vendor] = await tx
    .select({ id: V.id, name: V.name, isActive: V.isActive })
    .from(V)
    .where(eq(V.id, vendorId))
    .limit(1);

  if (!vendor) {
    throw new BadRequestError('판매처를 찾을 수 없습니다.');
  }

  if (!vendor.isActive) {
    throw new BadRequestError(`사용하지 않는 판매처입니다: ${vendor.name}`);
  }

  return { id: vendor.id, name: vendor.name };
}

export async function resolveManualOrderOrigin(
  tx: DbTx,
  dto: Pick<CreateSalesOrderDto, 'channelOrderId' | 'manualVendorId' | 'manualInputBatchId'>,
): Promise<ManualOrderOrigin | null> {
  if (!dto.manualVendorId) {
    if (dto.manualInputBatchId) {
      throw new BadRequestError('입력 차수에는 판매처가 필요합니다.');
    }

    return null;
  }

  const orderNo = manualVendorOrderNo(dto.channelOrderId);
  const vendor = await assertActiveManualVendor(tx, dto.manualVendorId);

  if (dto.manualInputBatchId) {
    await assertBatchOfVendor(tx, dto.manualInputBatchId, vendor.id);
  }

  return { vendorId: vendor.id, vendorName: vendor.name, batchId: dto.manualInputBatchId ?? null, orderNo };
}

export async function manualVendorNames(
  db: Pick<DbTx, 'select'>,
  orders: { manualVendorId: string | null }[],
): Promise<Map<string, string>> {
  const ids = [...new Set(orders.flatMap((order) => (order.manualVendorId ? [order.manualVendorId] : [])))];

  if (ids.length === 0) {
    return new Map();
  }

  const rows = await db.select({ id: V.id, name: V.name }).from(V).where(inArray(V.id, ids));

  return new Map(rows.map((row) => [row.id, row.name]));
}

// 같은 주문번호를 쓰는 판매처끼리 (채널, 주문번호) 유일 제약에 부딪히지 않게 한다
export function manualVendorChannelOrderId(origin: Pick<ManualOrderOrigin, 'vendorId' | 'orderNo'>): string {
  return `${origin.vendorId}:${origin.orderNo}`;
}

function manualVendorOrderNo(raw: string): string {
  const orderNo = raw.trim();

  if (orderNo.length === 0 || orderNo.length > MAX_ORDER_NO_LENGTH) {
    throw new BadRequestError(`주문번호는 1자 이상 ${MAX_ORDER_NO_LENGTH}자 이하여야 합니다.`);
  }

  return orderNo;
}

async function assertBatchOfVendor(tx: DbTx, batchId: string, vendorId: string): Promise<void> {
  const [batch] = await tx.select({ vendorId: B.vendorId }).from(B).where(eq(B.id, batchId)).limit(1);

  if (!batch) {
    throw new BadRequestError('입력 차수를 찾을 수 없습니다.');
  }

  if (batch.vendorId !== vendorId) {
    throw new BadRequestError('입력 차수와 주문의 판매처가 다릅니다.');
  }
}
