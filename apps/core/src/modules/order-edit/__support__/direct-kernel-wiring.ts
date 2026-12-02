import { ConfigService } from '@nestjs/config';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import {
  CORE_ORDER_STREAM,
  FULFILLMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  SHIPMENT_STREAM,
} from '@packages/event-contracts/streams';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { Wired } from '../../fulfillment/services/__support__';
import { assembleBoxWithdrawal } from '../../fulfillment/services/__support__/box-withdrawal-wiring';
import { FulfillmentCommandService } from '../../fulfillment/services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../../fulfillment/services/fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from '../../fulfillment/services/fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { outboxPublisherFor } from '../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { OneOrderDirectManager } from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.manager';
import { WaybillRepository } from '../../fulfillment/waybill/waybill.repository';

/** 직배 처리기 스펙이 손으로 조립하는 커널 둘 — 운영 배선과 같은 의존성(v2 모드) */
export function wireDirectKernels(
  dbService: DbService<typeof wmsSchema>,
  wired: Wired,
): { planning: ShipmentPlanningService; direct: OneOrderDirectManager } {
  const gate = new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' }));
  const commands = new FulfillmentCommandService(dbService);
  const planning = new ShipmentPlanningService(
    dbService,
    commands,
    wired.shipmentReservations,
    new FulfillmentInvariantService(),
    new AuditService(dbService),
    gate,
    assembleBoxWithdrawal(dbService),
    createCheckpointsForTesting(),
    wired.allocationSettler,
  );
  const direct = new OneOrderDirectManager(
    commands,
    wired.shipmentReservations,
    new FulfillmentInvariantService(),
    new AuditService(dbService),
    new WaybillRepository(dbService),
    gate,
    outboxPublisherFor(SHIPMENT_STREAM, dbService),
    outboxPublisherFor(FULFILLMENT_V2_STREAM, dbService),
    outboxPublisherFor(FULFILLMENT_STREAM, dbService),
    outboxPublisherFor(CORE_ORDER_STREAM, dbService),
    wired.allocationSettler,
  );
  return { planning, direct };
}
