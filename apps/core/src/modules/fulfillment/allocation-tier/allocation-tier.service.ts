import { Injectable } from '@nestjs/common';
import { AllocationTierTargetDto, ChangeAllocationTierDto } from '../dto/allocation-tier.dto';
import { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { AllocationTierManager } from './allocation-tier.manager';
import { AllocationTierReader } from './allocation-tier.reader';

@Injectable()
export class AllocationTierService {
  constructor(
    private readonly reader: AllocationTierReader,
    private readonly manager: AllocationTierManager,
  ) {}

  preview(dto: AllocationTierTargetDto) {
    return this.reader.preview(dto);
  }

  change(dto: ChangeAllocationTierDto, idempotencyKey: string, actor: ShipmentPlanningActor) {
    return this.manager.change(dto, idempotencyKey, actor);
  }
}
