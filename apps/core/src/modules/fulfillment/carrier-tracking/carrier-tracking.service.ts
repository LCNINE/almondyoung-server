import { Injectable } from '@nestjs/common';
import { CarrierTrackingManager } from './carrier-tracking.manager';
import { CarrierTrackingReader, pollingOf, type TrackedAttempt } from './carrier-tracking.reader';
import type { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { ConsignmentHandoverManager } from './consignment-handover.manager';
import { ConsignmentWaybillReader } from './consignment-waybill.reader';
import {
  ConsignmentHandoverResultDto,
  ConsignmentRevocationResultDto,
  ConsignmentWaybillPageDto,
  ConsignmentWaybillQueryDto,
  RecordConsignmentHandoverDto,
  RecordConsignmentRevocationDto,
} from './dto/consignment-waybill.dto';
import type { TrackingConfirmationFacts } from './carrier-tracking.judge';
import {
  CarrierTrackingAttentionDto,
  CarrierTrackingAttentionItemDto,
  CarrierTrackingConfirmResultDto,
  CarrierTrackingItemDto,
  CarrierTrackingPollingDto,
  CarrierTrackingShipmentDto,
  CarrierTrackingSummaryDto,
  ConfirmCarrierTrackingDto,
} from './dto/carrier-tracking.dto';

/** 한 화면에 그리는 줄 수. 수는 전부 센다. */
const ITEM_LIMIT = 200;

@Injectable()
export class CarrierTrackingService {
  constructor(
    private readonly reader: CarrierTrackingReader,
    private readonly manager: CarrierTrackingManager,
    private readonly consignment: ConsignmentWaybillReader,
    private readonly handovers: ConsignmentHandoverManager,
  ) {}

  recordHandover(
    holderId: string,
    dto: RecordConsignmentHandoverDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
  ): Promise<ConsignmentHandoverResultDto> {
    return this.handovers.record({ holderId, ...dto }, idempotencyKey, actor, new Date());
  }

  recordRevocation(
    holderId: string,
    dto: RecordConsignmentRevocationDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
  ): Promise<ConsignmentRevocationResultDto> {
    return this.handovers.revoke({ holderId, ...dto }, idempotencyKey, actor, new Date());
  }

  consignmentWaybills(holderId: string, query: ConsignmentWaybillQueryDto): Promise<ConsignmentWaybillPageDto> {
    const { from, to, limit, offset, needsCheck } = query;
    return this.consignment.forHolder(holderId, {
      from: new Date(from),
      to: new Date(to),
      limit,
      offset,
      needsCheck: needsCheck ?? false,
    });
  }

  async summary(): Promise<CarrierTrackingSummaryDto> {
    const now = new Date();
    const rows = await this.reader.listOpen(now);
    return { attention: rows.filter((row) => row.judgement.raised).length, polling: toPolling(rows, now) };
  }

  async attention(): Promise<CarrierTrackingAttentionDto> {
    const now = new Date();
    const rows = await this.reader.listOpen(now);
    const raised = rows.filter((row) => row.judgement.raised);
    const waiting = rows.filter(
      (row) => row.judgement.kind !== null && !row.judgement.raised && row.confirmation?.outcome === 'wait',
    );
    return {
      attention: raised.length,
      waiting: waiting.length,
      polling: toPolling(rows, now),
      items: await this.withBoxes(await this.toItems([...raised, ...waiting].slice(0, ITEM_LIMIT))),
    };
  }

  async forShipment(shipmentId: string): Promise<CarrierTrackingShipmentDto> {
    return { items: await this.toItems(await this.reader.listForShipment(shipmentId, new Date())) };
  }

  async recheck(dispatchAttemptId: string): Promise<CarrierTrackingShipmentDto> {
    return this.forShipment(await this.manager.recheck(dispatchAttemptId));
  }

  confirm(
    dispatchAttemptId: string,
    dto: ConfirmCarrierTrackingDto,
    idempotencyKey: string,
    actorId: string,
  ): Promise<CarrierTrackingConfirmResultDto> {
    return this.manager.confirm(dispatchAttemptId, dto, idempotencyKey, actorId);
  }

  private async withBoxes(items: CarrierTrackingItemDto[]): Promise<CarrierTrackingAttentionItemDto[]> {
    const boxes = await this.reader.boxesOf([...new Set(items.map((item) => item.shipmentId))]);

    return items.map((item) => {
      const box = boxes.get(item.shipmentId);

      return { ...item, box: box ? { ...box, orderDate: box.orderDate.toISOString() } : null };
    });
  }

  private async toItems(rows: TrackedAttempt[]): Promise<CarrierTrackingItemDto[]> {
    const [orders, confirmations] = await Promise.all([
      this.reader.ordersOf([...new Set(rows.map((row) => row.shipmentId))]),
      this.reader.confirmationsOf(rows.map((row) => row.dispatchAttemptId)),
    ]);
    return rows.map((row) => ({
      dispatchAttemptId: row.dispatchAttemptId,
      attemptNo: row.attemptNo,
      shipmentId: row.shipmentId,
      carrier: row.carrier,
      trackingNo: row.trackingNo,
      orders: orders.get(row.shipmentId) ?? [],
      kind: row.judgement.kind,
      raised: row.judgement.raised,
      accepted: row.judgement.accepted,
      recalled: row.attemptStatus === 'recalled',
      dispatchedAt: row.dispatchedAt.toISOString(),
      dueAt: row.judgement.dueAt.toISOString(),
      attemptedAt: row.check?.attemptedAt.toISOString() ?? null,
      answeredAt: row.check?.answeredAt?.toISOString() ?? null,
      lastOutcome: row.check?.outcome ?? null,
      scan:
        row.check?.scanCode && row.check.scanStatus && row.check.scanAt
          ? {
              code: row.check.scanCode,
              status: row.check.scanStatus,
              at: row.check.scanAt.toISOString(),
              location: row.check.scanLocation,
              reason: row.check.scanReason,
            }
          : null,
      scanKey: row.judgement.scanKey,
      confirmations: (confirmations.get(row.dispatchAttemptId) ?? []).map(toConfirmation),
    }));
  }
}

function toPolling(rows: TrackedAttempt[], now: Date): CarrierTrackingPollingDto {
  const polling = pollingOf(rows, now);
  return { lastAnsweredAt: polling.lastAnsweredAt?.toISOString() ?? null, failing: polling.failing };
}

function toConfirmation(row: TrackingConfirmationFacts) {
  return {
    id: row.id,
    kind: row.kind,
    outcome: row.outcome,
    resumeAt: row.resumeAt?.toISOString() ?? null,
    note: row.note,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
  };
}
