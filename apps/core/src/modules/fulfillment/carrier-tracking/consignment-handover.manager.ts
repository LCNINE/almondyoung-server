import { Inject, Injectable } from '@nestjs/common';
import type { DbTx } from '../../inventory/schema/inventory.schema';
import type { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { ConsignmentHandoverEmptyError, ConsignmentHandoverStaleError } from './consignment-handover.errors';
import { staleAttemptIdsOf, type ConsignmentHandoverFact } from './consignment-handover.judge';
import {
  CONSIGNMENT_HANDOVER_STORE,
  CONSIGNMENT_HANDOVER_TARGETS,
  type ConsignmentHandoverStore,
  type ConsignmentHandoverTargets,
} from './consignment-handover.ports';

const COMMAND_TYPE = 'consignment_waybill_handover';

export type ConsignmentHandoverInput = { holderId: string; dispatchAttemptIds: string[] };

/** 같은 키 재시도는 저장된 응답(JSON)을 그대로 돌려주므로 시각은 ISO 문자열로 둔다 */
export type ConsignmentHandoverResult = {
  recorded: number;
  handedOverAt: string;
  /** 같은 번호를 앞서 기록한 사람 — 두 담당자가 같은 번호를 알렸을 때 화면이 보인다 */
  previouslyRecorded: { dispatchAttemptId: string; recordedBy: string; handedOverAt: string }[];
};

@Injectable()
export class ConsignmentHandoverManager {
  constructor(
    private readonly commands: FulfillmentCommandService,
    @Inject(CONSIGNMENT_HANDOVER_STORE) private readonly store: ConsignmentHandoverStore,
    @Inject(CONSIGNMENT_HANDOVER_TARGETS) private readonly targets: ConsignmentHandoverTargets,
  ) {}

  /**
   * 화면이 복사한 «현재 번호» 묶음을 업체에 알렸다고 한 번에 남긴다. 전부 남기거나 하나도 남기지 않는다.
   * 같은 키로 다시 보내면(통신 유실) 처음 응답을 돌려주고, 같은 키에 다른 묶음이면 거절한다.
   */
  async record(
    input: ConsignmentHandoverInput,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    now: Date,
    tx?: DbTx,
  ): Promise<ConsignmentHandoverResult> {
    const ids = [...new Set(input.dispatchAttemptIds)].sort();
    if (ids.length === 0) throw new ConsignmentHandoverEmptyError();
    return this.commands.execute<ConsignmentHandoverResult>(
      {
        commandType: COMMAND_TYPE,
        idempotencyKey,
        canonicalRequest: { holderId: input.holderId, ids, actorId: actor.id },
      },
      async (trx, commandRequestId) => {
        const targets = await this.targets.lockAndJudge(trx, input.holderId, ids);
        const stale = staleAttemptIdsOf(ids, targets);
        if (stale.length > 0) throw new ConsignmentHandoverStaleError(stale.length);

        const rows: ConsignmentHandoverFact[] = targets.flatMap((t) =>
          t.handoverDispatchAttemptId !== null && t.trackingNo !== null && ids.includes(t.handoverDispatchAttemptId)
            ? [
                {
                  dispatchAttemptId: t.handoverDispatchAttemptId,
                  shipmentId: t.shipmentId,
                  salesOrderIds: t.salesOrderIds,
                  trackingNo: t.trackingNo,
                  handedOverAt: now,
                  recordedBy: actor.id,
                },
              ]
            : [],
        );
        const before = await this.store.listFor(trx, { shipmentIds: rows.map((r) => r.shipmentId), salesOrderIds: [] });
        const inserted = await this.store.insert(trx, commandRequestId, rows);
        const response: ConsignmentHandoverResult = {
          recorded: rows.length,
          handedOverAt: now.toISOString(),
          previouslyRecorded: before
            .filter((h) => ids.includes(h.dispatchAttemptId))
            .map((h) => ({
              dispatchAttemptId: h.dispatchAttemptId,
              recordedBy: h.recordedBy,
              handedOverAt: h.handedOverAt.toISOString(),
            })),
        };
        return { response, resourceType: 'consignment_waybill_handover', resourceId: inserted[0].id };
      },
      tx,
    );
  }
}
