import { Injectable } from '@nestjs/common';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { NotFoundError } from '@app/shared';
import { desc, eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';

export type SupplierDeliveryRecord =
  | { confirmed: false }
  | { confirmed: true; actorId: string; confirmedAt: string; evidenceSource: 'manual'; evidence: string };

@Injectable()
export class SupplierDeliveryConfirmationReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  getRecord(shipmentId: string, tx?: DbTx): Promise<SupplierDeliveryRecord> {
    return this.dbService.run(async (trx): Promise<SupplierDeliveryRecord> => {
      const [shipment] = await trx
        .select({ supplierId: wmsTables.shipments.supplierId })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, shipmentId));
      if (!shipment?.supplierId) throw new NotFoundError('공급처 상자를 찾을 수 없습니다.');

      const [record] = await trx
        .select({
          actorId: wmsTables.supplierDeliveryConfirmations.actorId,
          confirmedAt: wmsTables.supplierDeliveryConfirmations.confirmedAt,
          evidence: wmsTables.supplierDeliveryConfirmations.evidence,
        })
        .from(wmsTables.supplierDeliveryConfirmations)
        .where(eq(wmsTables.supplierDeliveryConfirmations.shipmentId, shipmentId))
        .orderBy(desc(wmsTables.supplierDeliveryConfirmations.confirmedAt))
        .limit(1);
      if (!record) return { confirmed: false };

      return {
        confirmed: true,
        actorId: record.actorId,
        confirmedAt: record.confirmedAt.toISOString(),
        evidenceSource: 'manual',
        evidence: record.evidence,
      };
    }, tx);
  }
}
