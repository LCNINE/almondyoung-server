import { Injectable } from '@nestjs/common';
import { PrintProductSpecRepository } from '../repositories/print-product-spec.repository';
import { PrintCatalogReader, PrintCombo, PrintSize } from './print-catalog.reader';
import { PrintKind } from './print-kind-products';
import {
  PrintProductPublisher,
  PublishPrintProductInput,
  PublishPrintProductResult,
  RepublishOptions,
} from './print-product-publisher';

@Injectable()
export class PrintCatalogService {
  constructor(
    private readonly reader: PrintCatalogReader,
    private readonly publisher: PrintProductPublisher,
    private readonly specs: PrintProductSpecRepository,
  ) {}

  options(kind: PrintKind, size: PrintSize) {
    return this.reader.options(kind, size);
  }

  quotes(kind: PrintKind, size: PrintSize, combos: PrintCombo[]) {
    return this.reader.quotes(kind, size, combos);
  }

  publish(input: PublishPrintProductInput, userId: string): Promise<PublishPrintProductResult> {
    return this.publisher.publish(input, userId);
  }

  republish(input: PublishPrintProductInput & { masterId: string }, userId: string, options: RepublishOptions) {
    return this.publisher.republish(input, userId, options);
  }

  async claimedMaster(templateId: string): Promise<{ masterId: string | null }> {
    return { masterId: await this.specs.findClaimedMaster(templateId) };
  }
}
