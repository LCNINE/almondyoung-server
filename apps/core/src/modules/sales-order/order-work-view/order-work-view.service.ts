import { Injectable } from '@nestjs/common';
import { OrderWorkViewResponseDto } from './order-work-view.dto';
import { OrderWorkViewReader } from './order-work-view.reader';

@Injectable()
export class OrderWorkViewService {
  constructor(private readonly reader: OrderWorkViewReader) {}

  async forOrders(salesOrderIds: string[]): Promise<OrderWorkViewResponseDto> {
    return { orders: await this.reader.forOrders(salesOrderIds) };
  }
}
