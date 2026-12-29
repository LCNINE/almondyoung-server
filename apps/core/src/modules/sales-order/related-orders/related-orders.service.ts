import { Injectable } from '@nestjs/common';
import { RelatedOrdersReader } from './related-orders.reader';

@Injectable()
export class RelatedOrdersService {
  constructor(private readonly reader: RelatedOrdersReader) {}

  page(salesOrderId: string, cursor?: string) {
    return this.reader.page(salesOrderId, cursor);
  }
}
