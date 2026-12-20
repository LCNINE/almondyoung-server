import { Injectable } from '@nestjs/common';
import { SupplierDeliveryConfirmationManager } from './supplier-delivery-confirmation.manager';

@Injectable()
export class SupplierDeliveryConfirmationService {
  constructor(private readonly manager: SupplierDeliveryConfirmationManager) {}

  confirm(shipmentId: string, evidence: string, idempotencyKey: string, actorId: string) {
    return this.manager.confirm(shipmentId, evidence, idempotencyKey, actorId);
  }
}
