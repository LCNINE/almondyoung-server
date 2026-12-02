import { randomUUID } from 'crypto';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';

/** 공급처 한 행을 만들고 SKU 에 연결한다 — 직배 스펙이 «넘길 곳»으로 쓴다. 공급처 id 를 돌려준다 */
export async function seedSupplier(tx: DbTx, skuId: string): Promise<string> {
  const [supplier] = await tx
    .insert(wmsTables.suppliers)
    .values({ name: `it-order-edit-${randomUUID().slice(0, 8)}` })
    .returning({ id: wmsTables.suppliers.id });
  await tx.insert(wmsTables.skuSuppliers).values({ skuId, supplierId: supplier.id });
  return supplier.id;
}
