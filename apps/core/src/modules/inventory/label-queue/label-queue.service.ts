import { Injectable } from '@nestjs/common';
import type { DbTx } from '../schema/inventory.schema';
import type {
  LabelQueueAddDto,
  LabelQueueAddResultDto,
  LabelQueueConsumeDto,
  LabelQueueConsumeResultDto,
  LabelQueueDeleteDto,
  LabelQueueDeleteResultDto,
  LabelQueueLineDto,
  LabelQueueListDto,
  LabelQueueReceiveDto,
  LabelQueueReceiveResultDto,
  LabelQueueSort,
} from './label-queue.dto';
import { LabelQueueManager } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';

@Injectable()
export class LabelQueueService {
  constructor(
    private readonly reader: LabelQueueReader,
    private readonly manager: LabelQueueManager,
  ) {}

  async list(sort: LabelQueueSort, warehouseId?: string, tx?: DbTx): Promise<LabelQueueListDto> {
    const lines = warehouseId
      ? await this.reader.listForWarehouse(sort, warehouseId, tx)
      : await this.reader.list(sort, tx);

    return { lines };
  }

  add(dto: LabelQueueAddDto, tx?: DbTx): Promise<LabelQueueAddResultDto> {
    return this.manager.add(dto.items, tx);
  }

  setCopies(id: string, copies: number, tx?: DbTx): Promise<LabelQueueLineDto> {
    return this.manager.setCopies(id, copies, tx);
  }

  remove(dto: LabelQueueDeleteDto, tx?: DbTx): Promise<LabelQueueDeleteResultDto> {
    return this.manager.remove(dto, tx);
  }

  consume(dto: LabelQueueConsumeDto, tx?: DbTx): Promise<LabelQueueConsumeResultDto> {
    return this.manager.consume(dto.items, tx);
  }

  receive(dto: LabelQueueReceiveDto, actorId?: string, tx?: DbTx): Promise<LabelQueueReceiveResultDto> {
    return this.manager.receive(dto, actorId, tx);
  }
}
