import { DbService } from '@app/db';
import { wmsSchema } from '../../../inventory/schema/inventory.schema';
import { AuditService } from '../../../inventory/shared/services/audit.service';
import { FulfillmentCommandService } from '../../services/fulfillment-command.service';
import { FulfillmentWorkflowGate } from '../../services/fulfillment-workflow-gate.service';
import { StockAllocationSettler } from '../../stock-allocation/allocation-settler';
import { AllocationTierManager } from '../allocation-tier.manager';
import { AllocationTierReader } from '../allocation-tier.reader';
import { AllocationTierService } from '../allocation-tier.service';

/** 손으로 조립하는 스펙·하네스의 순위 명령 — 운영 배선(FulfillmentModule)과 같은 의존성. 맞추기는 넘겨받은 것을 쓴다. */
export function wireAllocationTier(
  dbService: DbService<typeof wmsSchema>,
  settler: StockAllocationSettler,
  workflowGate: FulfillmentWorkflowGate,
): { reader: AllocationTierReader; manager: AllocationTierManager; service: AllocationTierService } {
  const reader = new AllocationTierReader(dbService);
  const manager = new AllocationTierManager(
    new FulfillmentCommandService(dbService),
    settler,
    reader,
    new AuditService(dbService),
    workflowGate,
  );
  return { reader, manager, service: new AllocationTierService(reader, manager) };
}
