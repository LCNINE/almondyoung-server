import { Injectable } from '@nestjs/common';
import { OrderStepRemaining, OrderStepsReader } from './order-steps.reader';

@Injectable()
export class OrderStepsService {
  constructor(private readonly reader: OrderStepsReader) {}

  remaining(): Promise<OrderStepRemaining> {
    return this.reader.remaining(new Date());
  }
}
