import { createCheckpointsForTesting } from '@app/authorization';
import { randomUUID } from 'crypto';
import { assembleLabels } from '../../waybill/__support__/label-fixtures';
import { ConfigService } from '@nestjs/config';
import { DbService } from '@app/db';
import { BatchControlledStockGuard } from '../../../inventory/core/services/batch-controlled-stock.guard';
import { InventoryCommandService } from '../../../inventory/core/services/inventory-command.service';
import { LocationService } from '../../../inventory/core/services/location.service';
import { StockEventStore } from '../../../inventory/core/repositories/stock-event.store';
import { allocationSettlerFor } from '../../stock-allocation/__support__/settler-wiring';
import { StockAllocationSettler } from '../../stock-allocation/allocation-settler';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { DbTx, wmsSchema } from '../../../inventory/schema/inventory.schema';
import { outboxPublisherFor } from '../../outbox/__support__/outbox-publisher.factory';
import {
  FULFILLMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  INVENTORY_STREAM,
  SHIPMENT_STREAM,
  CORE_ORDER_STREAM,
} from '@packages/event-contracts/streams';
import { AuditService } from '../../../inventory/shared/services/audit.service';
import { BarcodeService } from '../../../inventory/shared/services/barcode.service';
import { UnifiedReservationService } from '../../../inventory/shared/services/unified-reservation.service';
import { BatchInventorySessionService } from '../batch-inventory-session.service';
import { BatchSessionRecoveryService } from '../batch-session-recovery.service';
import { FulfillmentCommandService } from '../fulfillment-command.service';
import { FulfillmentInvariantService } from '../fulfillment-invariant.service';
import { FulfillmentProgressService } from '../fulfillment-progress.service';
import { FulfillmentWorkflowGate } from '../fulfillment-workflow-gate.service';
import { OutboundBatchOrchestrator } from '../outbound-batch-orchestrator.service';
import { BoxAllocationManager } from '../box-allocation.manager';
import { BoxWithdrawalService } from '../box-withdrawal.service';
import { ShortPickExitService } from '../short-pick-exit.service';
import { ShipmentShortPickService } from '../shipment-short-pick.service';
import { ToteLifecycleService } from '../tote-lifecycle.service';
import type { BatchStartDeps } from '../../picking/allocation/allocation.types';
import { PickingProcessService } from '../picking-process.service';
import { PickingStrategyRegistry } from '../../picking/picking-strategy.registry';
import { AggregateThenSortPickingStrategy } from '../../picking/aggregate-then-sort.strategy';
import { DiscretePickingStrategy } from '../../picking/discrete-picking.strategy';
import { ReturnBinService } from '../return-bin.service';
import { ShipmentDispatchService } from '../shipment-dispatch.service';
import { ShipmentPlanningService } from '../shipment-planning.service';
import { BoxReturnService } from '../box-return.service';
import { ShipmentReservationService } from '../shipment-reservation.service';
import { LocationOutboundService } from '../location-outbound.service';
import { SimpleOutboundService } from '../simple-outbound.service';
import { WaybillService } from '../../waybill/waybill.service';
import { WaybillManager } from '../../waybill/waybill.manager';
import { WaybillReader } from '../../waybill/waybill.reader';
import { WaybillRepository } from '../../waybill/waybill.repository';

export function ambientDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> => fn(provided ?? tx),
  } as unknown as DbService<typeof wmsSchema>;
}

export function assembleOutbound(tx: DbTx) {
  return assembleOutboundWithDb(ambientDbService(tx));
}

/** Real transaction-owning adapter for listening HTTP acceptance suites. */
export function assembleOutboundWithDb(dbService: DbService<typeof wmsSchema>) {
  const workflowGate = new FulfillmentWorkflowGate(
    new ConfigService({
      FULFILLMENT_WORKFLOW_MODE: 'v2',
      FULFILLMENT_V2_CUTOVER_AT: '1970-01-01T00:00:00.000Z',
    }),
  );
  const commands = new FulfillmentCommandService(dbService);
  const invariant = new FulfillmentInvariantService();
  const audit = new AuditService(dbService);
  const controlled = new BatchControlledStockGuard();
  const sessions = new BatchInventorySessionService(dbService, audit);
  const inventoryPublisher = outboxPublisherFor(INVENTORY_STREAM, dbService);
  const shipmentPublisher = outboxPublisherFor(SHIPMENT_STREAM, dbService);
  const fulfillmentV2Publisher = outboxPublisherFor(FULFILLMENT_V2_STREAM, dbService);
  const fulfillmentV1Publisher = outboxPublisherFor(FULFILLMENT_STREAM, dbService);
  const coreOrderPublisher = outboxPublisherFor(CORE_ORDER_STREAM, dbService);
  const sellable = new ProductSellableQuantityService(dbService as never, inventoryPublisher);
  const eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable), controlled);
  const inventory = new InventoryCommandService(
    dbService,
    eventStore,
    inventoryPublisher,
    new LocationService(dbService),
    controlled,
  );
  const unified = new UnifiedReservationService(dbService, sellable);
  const shipmentReservations = new ShipmentReservationService(
    dbService,
    unified,
    new FulfillmentProgressService(),
    invariant,
  );
  // 계획·출고·결품·송장 정리가 같은 Settler 로 맞춘다 — 스펙이 spy 할 수 있게 낸다
  const allocationSettler = new StockAllocationSettler(shipmentReservations, unified);
  // dispatch·picking 은 WaybillService 의 읽기/CAS 만, 취소 이탈은 로컬 무효화(void)만 소비한다 — carrier registry·issue
  // machine 은 이 경로에서 호출되지 않아 stub 으로 충분(waybill.manager.integration.spec 패턴). void 는 commands 를 탄다.
  const waybills = new WaybillService(
    new WaybillManager(
      new WaybillReader(dbService),
      new WaybillRepository(dbService),
      {} as never,
      {} as never,
      commands,
      {} as never,
      dbService,
      allocationSettler,
    ),
  );
  const boxes = new BoxAllocationManager(sessions, controlled);
  const totes = new ToteLifecycleService(dbService);
  const shortPicks = new ShortPickExitService(waybills, audit, allocationSettler);
  const withdrawals = new BoxWithdrawalService(invariant, boxes, totes, waybills, audit, shortPicks);
  const planning = new ShipmentPlanningService(
    dbService,
    commands,
    shipmentReservations,
    invariant,
    audit,
    workflowGate,
    withdrawals,
    createCheckpointsForTesting(),
    allocationSettler,
  );
  // orchestrator 의 moduleRef 는 배치를 떠난 박스의 대기 오퍼레이션 재개에만 쓰인다 — 취소는 위의 계획 서비스가 잇고,
  // 합포장(ConsolidationService)은 단순출고 경로가 닿지 않으므로 no-op stub 이면 된다.
  const moduleRef = {
    get: (type: unknown) => (type === ShipmentPlanningService ? planning : { resumePending: async () => {} }),
  } as never;
  const batches = new OutboundBatchOrchestrator(
    dbService,
    commands,
    invariant,
    waybills,
    audit,
    workflowGate,
    moduleRef,
    boxes,
    withdrawals,
    createCheckpointsForTesting(),
  );
  const labelGuard = assembleLabels(dbService).guard;
  const discrete = new DiscretePickingStrategy(
    commands,
    workflowGate,
    sessions,
    batches,
    labelGuard,
    createCheckpointsForTesting(),
  );
  const barcodes = new BarcodeService(dbService);
  const returnBins = new ReturnBinService(dbService, commands, workflowGate, sessions, barcodes, audit);
  const returns = new BoxReturnService(
    commands,
    workflowGate,
    withdrawals,
    boxes,
    returnBins,
    barcodes,
    planning,
    batches,
    waybills,
  );
  const aggregate = new AggregateThenSortPickingStrategy(
    commands,
    workflowGate,
    sessions,
    batches,
    labelGuard,
    boxes,
    withdrawals,
    returnBins,
    returns,
    createCheckpointsForTesting(),
  );
  const picking = new PickingProcessService(
    dbService,
    commands,
    workflowGate,
    sessions,
    invariant,
    controlled,
    waybills,
    returns,
    new PickingStrategyRegistry(dbService, [discrete]),
  );
  const dispatch = new ShipmentDispatchService(
    dbService,
    commands,
    inventory,
    sessions,
    shipmentReservations,
    waybills,
    barcodes,
    shipmentPublisher,
    fulfillmentV2Publisher,
    fulfillmentV1Publisher,
    audit,
    workflowGate,
    coreOrderPublisher,
    labelGuard,
    allocationSettler,
  );
  const simple = new SimpleOutboundService(dbService, batches, picking, workflowGate, commands, dispatch, barcodes);
  // 테스트 배선의 전략 레지스트리는 discrete 만 안다 — 다른 방식의 배치는 이것으로 startBatchPicking 을 직접 부른다.
  const startDeps: BatchStartDeps = {
    commands,
    workflowGate,
    sessions,
    invariant,
    controlledStock: controlled,
    waybills,
  };
  return {
    simple,
    dispatch,
    allocationSettler,
    waybills,
    picking,
    batches,
    sessions,
    boxes,
    withdrawals,
    planning,
    totes,
    startDeps,
    recovery: new BatchSessionRecoveryService(dbService, audit, controlled),
    location: new LocationOutboundService(dbService, commands, simple),
    returnBins,
    returns,
    aggregate,
    shortPick: new ShipmentShortPickService(
      commands,
      audit,
      workflowGate,
      boxes,
      withdrawals,
      createCheckpointsForTesting(),
    ),
  };
}

export function assembleSimpleOutbound(tx: DbTx): SimpleOutboundService {
  return assembleOutbound(tx).simple;
}

export function assembleLocationOutbound(tx: DbTx): LocationOutboundService {
  return assembleOutbound(tx).location;
}

/** 「작업 시작」 — 지연 시작이 사라져 prepare 전에 반드시 불러야 한다(스펙 §6). */
export async function startBatchFor(tx: DbTx, fixture: { batchId: string; actorId: string }) {
  return assembleOutbound(tx).picking.start(
    { batchId: fixture.batchId, actorId: fixture.actorId, idempotencyKey: `start-${randomUUID()}` },
    tx,
  );
}
