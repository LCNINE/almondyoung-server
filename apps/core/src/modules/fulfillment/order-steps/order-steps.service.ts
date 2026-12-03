import { Injectable } from '@nestjs/common';
import { OrderStepsReader } from './order-steps.reader';

@Injectable()
export class OrderStepsService {
  constructor(private readonly reader: OrderStepsReader) {}

  async matching(): Promise<{ count: number }> {
    return { count: await this.reader.matching(new Date()) };
  }

  async outboundBatches(): Promise<{ count: number }> {
    return { count: await this.reader.outboundBatches() };
  }
}
