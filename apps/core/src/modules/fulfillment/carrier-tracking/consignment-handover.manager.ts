import { Inject, Injectable } from '@nestjs/common';
import type { DbTx } from '../../inventory/schema/inventory.schema';
import type { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import {
  ConsignmentHandoverEmptyError,
  ConsignmentHandoverStaleError,
  ConsignmentRevocationStaleError,
} from './consignment-handover.errors';
import {
  handoverStateOf,
  openHandoversOf,
  staleAttemptIdsOf,
  type ConsignmentHandoverFact,
  type ConsignmentHandoverMethod,
} from './consignment-handover.judge';
import {
  CONSIGNMENT_HANDOVER_STORE,
  CONSIGNMENT_HANDOVER_TARGETS,
  type ConsignmentHandoverStore,
  type ConsignmentHandoverTargets,
} from './consignment-handover.ports';

const COMMAND_TYPE = 'consignment_waybill_handover';
const REVOKE_COMMAND_TYPE = 'consignment_waybill_revocation';

export type ConsignmentHandoverInput = {
  holderId: string;
  dispatchAttemptIds: string[];
  method: ConsignmentHandoverMethod;
};

export type ConsignmentRevocationInput = {
  holderId: string;
  shipmentIds: string[];
  method: ConsignmentHandoverMethod;
};

export type ConsignmentRevocationResult = {
  revoked: number;
  revokedAt: string;
  /** 무효 알림을 먼저 남긴 기록 — 두 담당자가 같은 상자를 눌렀을 때 늦은 쪽이 앞선 사람을 본다 */
  previouslyRevoked: {
    shipmentId: string;
    dispatchAttemptId: string;
    recordedBy: string;
    handedOverAt: string;
    method: ConsignmentHandoverMethod;
  }[];
};

/** 같은 키 재시도는 저장된 응답(JSON)을 그대로 돌려주므로 시각은 ISO 문자열로 둔다 */
export type ConsignmentHandoverResult = {
  recorded: number;
  handedOverAt: string;
  /** 같은 번호를 앞서 기록한 사람마다 가장 늦은 기록 — 두 담당자가 같은 번호를 알렸을 때 화면이 보인다 */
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
        canonicalRequest: { holderId: input.holderId, ids, method: input.method, actorId: actor.id },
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
                  method: input.method,
                  kind: 'handover' as const,
                },
              ]
            : [],
        );
        const before = await this.store.previousFor(
          trx,
          rows.map((r) => r.dispatchAttemptId),
        );
        const inserted = await this.store.insert(trx, commandRequestId, rows);
        const response: ConsignmentHandoverResult = {
          recorded: rows.length,
          handedOverAt: now.toISOString(),
          previouslyRecorded: before.map((h) => ({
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

  /**
   * 지금 번호가 없는 상자(되돌림·송장 무효)에서 업체에 알렸던 번호가 이제 무효라고 알렸음을 남긴다.
   * 택배사 접수 취소와는 다른 일이다. 상자마다 아직 무효를 알리지 않은 번호에 한 줄씩 남기고, 전부 남기거나 하나도 남기지 않는다.
   * 이미 다른 담당자가 무효를 알린 상자는 새로 남기지 않고 앞선 기록을 돌려준다.
   */
  async revoke(
    input: ConsignmentRevocationInput,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    now: Date,
    tx?: DbTx,
  ): Promise<ConsignmentRevocationResult> {
    const shipmentIds = [...new Set(input.shipmentIds)].sort();
    if (shipmentIds.length === 0) throw new ConsignmentHandoverEmptyError();
    return this.commands.execute<ConsignmentRevocationResult>(
      {
        commandType: REVOKE_COMMAND_TYPE,
        idempotencyKey,
        canonicalRequest: { holderId: input.holderId, shipmentIds, method: input.method, actorId: actor.id },
      },
      async (trx, commandRequestId) => {
        const targets = await this.targets.lockAndJudgeShipments(trx, input.holderId, shipmentIds);
        const facts = await this.store.listFor(trx, { shipmentIds, salesOrderIds: [] });
        const judged = targets.map((target) => ({ target, state: handoverStateOf(target, facts) }));
        const revocable = new Set(
          judged.flatMap((j) =>
            j.state.state === 'handed_number_invalid' || j.state.state === 'revoked' ? [j.target.shipmentId] : [],
          ),
        );
        const stale = shipmentIds.filter((id) => !revocable.has(id));
        if (stale.length > 0) throw new ConsignmentRevocationStaleError(stale.length);

        const rows: ConsignmentHandoverFact[] = judged.flatMap(({ target }) =>
          openHandoversOf(facts.filter((f) => f.shipmentId === target.shipmentId)).map((open) => ({
            dispatchAttemptId: open.dispatchAttemptId,
            shipmentId: target.shipmentId,
            salesOrderIds: target.salesOrderIds,
            trackingNo: open.trackingNo,
            handedOverAt: now,
            recordedBy: actor.id,
            method: input.method,
            kind: 'revoke' as const,
          })),
        );
        const previouslyRevoked = judged.flatMap(({ target, state }) =>
          state.state === 'revoked'
            ? [
                {
                  shipmentId: target.shipmentId,
                  dispatchAttemptId: state.last.dispatchAttemptId,
                  recordedBy: state.last.recordedBy,
                  handedOverAt: state.last.handedOverAt.toISOString(),
                  method: state.last.method,
                },
              ]
            : [],
        );
        const inserted = await this.store.insert(trx, commandRequestId, rows);
        const response: ConsignmentRevocationResult = {
          revoked: rows.length,
          revokedAt: now.toISOString(),
          previouslyRevoked,
        };
        return {
          response,
          resourceType: 'consignment_waybill_revocation',
          resourceId: inserted[0]?.id ?? commandRequestId,
        };
      },
      tx,
    );
  }
}
