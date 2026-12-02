import { Injectable } from '@nestjs/common';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import { OrderEditApplyInput, OrderEditManager } from './order-edit.manager';
import { OrderEditApplyResult, OrderEditInput, OrderEditPreviewResult } from './order-edit.types';

@Injectable()
export class OrderEditService {
  constructor(private readonly manager: OrderEditManager) {}

  preview(
    dto: { salesOrderId: string; edit: OrderEditInput },
    actor: ShipmentPlanningActor,
  ): Promise<OrderEditPreviewResult> {
    return this.manager.preview(dto.salesOrderId, dto.edit, actor);
  }

  apply(dto: OrderEditApplyInput, idempotencyKey: string, actor: ShipmentPlanningActor): Promise<OrderEditApplyResult> {
    return this.manager.apply(dto, idempotencyKey, actor);
  }
}
