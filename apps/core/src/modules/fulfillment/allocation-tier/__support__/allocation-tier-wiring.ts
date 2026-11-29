import { DbService } from '@app/db';
import { randomUUID } from 'crypto';
import { DbTx, wmsSchema } from '../../../inventory/schema/inventory.schema';
import { AuditService } from '../../../inventory/shared/services/audit.service';
import { AllocationTierResultDto, AllocationTierTargetDto } from '../../dto/allocation-tier.dto';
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

/** 실제 순위 명령으로 순위를 바꾼다 — 미리 보고 그 토큰으로 적용한다(사유는 고정). 다른 스펙이 «순위를 바꾼 뒤»를 만들 때 쓴다. */
export async function changeTierOf(
  tiers: { reader: AllocationTierReader; manager: AllocationTierManager },
  tx: DbTx,
  target: AllocationTierTargetDto,
): Promise<AllocationTierResultDto> {
  const seen = await tiers.reader.preview(target, tx);
  return tiers.manager.change(
    { ...target, reason: '순위 바꿈', reasonCode: 'promised_next_arrival', previewToken: seen.token },
    `tier-${randomUUID()}`,
    { id: randomUUID(), roles: ['master'] },
    tx,
  );
}
