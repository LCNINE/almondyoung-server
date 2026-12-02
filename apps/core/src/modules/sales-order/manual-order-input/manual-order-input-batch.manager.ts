import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { assertActiveManualVendor } from './manual-order-origin';
import { CreateManualOrderInputBatchDto, ManualOrderInputBatchDto } from './order-inputs.dto';

@Injectable()
export class ManualOrderInputBatchManager {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async create(
    dto: CreateManualOrderInputBatchDto,
    createdBy: string,
    createdByName: string | null,
    tx?: DbTx,
  ): Promise<ManualOrderInputBatchDto> {
    return this.dbService.run(async (trx) => {
      await assertActiveManualVendor(trx, dto.vendorId);

      const [batch] = await trx
        .insert(wmsTables.manualOrderInputBatches)
        .values({
          vendorId: dto.vendorId,
          fileName: dto.fileName,
          totalCount: dto.totalCount,
          createdBy,
          createdByName,
        })
        .returning();

      return batch;
    }, tx);
  }
}
