import { Injectable } from '@nestjs/common';
import { asc, inArray } from 'drizzle-orm';
import { wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { lockShipmentConnectedComponentGraph } from '../services/shipment-reservation.service';
import type { ConsignmentHandoverTarget, ConsignmentHandoverTargets } from './consignment-handover.ports';
import { ConsignmentWaybillReader } from './consignment-waybill.reader';

/**
 * 기록하려는 출고의 상자를 출고 되돌림과 같은 잠금(출고주문 항목 → 상자 → 상자 줄)으로 잡고 다시 판정한다.
 * 되돌림이 먼저 끝났으면 그 결과를 보고, 기록이 먼저면 되돌림이 기록 뒤로 밀린다.
 */
@Injectable()
export class ConsignmentHandoverTargetReader implements ConsignmentHandoverTargets {
  constructor(private readonly waybills: ConsignmentWaybillReader) {}

  async lockAndJudge(tx: DbTx, holderId: string, dispatchAttemptIds: string[]): Promise<ConsignmentHandoverTarget[]> {
    const ids = [...new Set(dispatchAttemptIds)].sort();
    if (ids.length === 0) return [];
    // 출고가 어느 상자의 것인지는 바뀌지 않는다 — 잠근 뒤 다시 읽지 않는다
    return this.lockAndJudgeShipments(tx, holderId, await this.shipmentsOf(tx, ids));
  }

  async lockAndJudgeShipments(
    tx: DbTx,
    holderId: string,
    requestedShipmentIds: string[],
  ): Promise<ConsignmentHandoverTarget[]> {
    const shipmentIds = [...new Set(requestedShipmentIds)].sort();
    if (shipmentIds.length === 0) return [];
    const seeds = await this.itemsOf(tx, shipmentIds);
    if (seeds.length === 0) return [];
    await lockShipmentConnectedComponentGraph(tx, seeds);

    const judged = await this.waybills.judgeShipments(tx, holderId, shipmentIds);
    const orders = await this.waybills.salesOrdersOf(tx, shipmentIds);
    return judged.shipments.map((s) => ({
      shipmentId: s.shipmentId,
      handoverDispatchAttemptId: s.handoverDispatchAttemptId,
      trackingNo: judged.rows.find((r) => r.dispatchAttemptId === s.handoverDispatchAttemptId)?.trackingNo ?? null,
      salesOrderIds: orders.get(s.shipmentId) ?? [],
      attention: s.attention,
    }));
  }

  private async shipmentsOf(tx: DbTx, attemptIds: string[]): Promise<string[]> {
    const rows = await tx
      .selectDistinct({ shipmentId: wmsTables.dispatchAttempts.shipmentId })
      .from(wmsTables.dispatchAttempts)
      .where(inArray(wmsTables.dispatchAttempts.id, attemptIds))
      .orderBy(asc(wmsTables.dispatchAttempts.shipmentId));
    return rows.map((r) => r.shipmentId);
  }

  private async itemsOf(tx: DbTx, shipmentIds: string[]): Promise<string[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .selectDistinct({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds));
    return rows.map((r) => r.id);
  }
}
