import { Injectable } from '@nestjs/common';
import { SupplierDeliveryConfirmationManager } from './supplier-delivery-confirmation.manager';
import { SupplierDeliveryConfirmationReader } from './supplier-delivery-confirmation.reader';

@Injectable()
export class SupplierDeliveryConfirmationService {
  constructor(
    private readonly manager: SupplierDeliveryConfirmationManager,
    private readonly reader: SupplierDeliveryConfirmationReader,
  ) {}

  confirm(shipmentId: string, evidence: string, idempotencyKey: string, actorId: string) {
    return this.manager.confirm(shipmentId, evidence, idempotencyKey, actorId);
  }

  getRecord(shipmentId: string) {
    return this.reader.getRecord(shipmentId);
  }
}
