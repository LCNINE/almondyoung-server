import { Injectable } from '@nestjs/common';
import { ManualOrderInputBatchManager } from './manual-order-input-batch.manager';
import {
  CreateManualOrderInputBatchDto,
  ManualOrderInputBatchDto,
  OrderInputRoundsDto,
  OrderInputRoundsQueryDto,
  OrderInputSummaryDto,
} from './order-inputs.dto';
import { OrderInputsReader } from './order-inputs.reader';

@Injectable()
export class OrderInputsService {
  constructor(
    private readonly reader: OrderInputsReader,
    private readonly batches: ManualOrderInputBatchManager,
  ) {}

  createBatch(
    dto: CreateManualOrderInputBatchDto,
    createdBy: string,
    createdByName: string | null,
  ): Promise<ManualOrderInputBatchDto> {
    return this.batches.create(dto, createdBy, createdByName);
  }

  async rounds(query: OrderInputRoundsQueryDto): Promise<OrderInputRoundsDto> {
    return { date: query.date, rounds: await this.reader.rounds(query) };
  }

  summary(date: string): Promise<OrderInputSummaryDto> {
    return this.reader.summary(date);
  }
}
