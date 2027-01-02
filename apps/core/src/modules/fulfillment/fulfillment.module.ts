import { Module } from '@nestjs/common';
import { EventsModule } from '@app/events';
import {
  FULFILLMENT_STREAM,
  CORE_ORDER_STREAM,
  SHIPMENT_STREAM,
  FULFILLMENT_V2_STREAM,
} from '@packages/event-contracts';
import { CHANNEL_ORDERS_COMMAND_STREAM } from '@packages/event-contracts/streams';

import { CoreInventoryModule } from '../inventory/core/inventory.module';
import { SharedModule } from '../inventory/shared/shared.module';
import { ProductMatchingModule } from '../product-matching/product-matching.module';
import { SalesOrderModule } from '../sales-order/sales-order.module';
import { ProductSellableQuantityModule } from '../inventory/product-sellable-quantity/product-sellable-quantity.module';
import { WarehouseModule } from '../inventory/warehouse/warehouse.module';
import { StockProjectionModule } from '../inventory/stock-projection/stock-projection.module';
import { FulfillmentOrderCreationBacklogModule } from './backlog/fulfillment-order-creation-backlog.module';
import { StockAllocationModule } from './stock-allocation/stock-allocation.module';
import { FulfillmentCommandModule } from './fulfillment-command.module';
import { WaybillModule } from './waybill/waybill.module';

// Outbox

// Services
import { FulfillmentsService } from './services/fulfillments.service';
import { FulfillmentOrderCreationBacklogWorker } from './services/fulfillment-order-creation-backlog.worker';
import { AvailabilityService } from './services/availability.service';
import { PoliciesService } from './services/policies.service';
import { PickingProcessService } from './services/picking-process.service';
import { ConsolidationService } from './services/consolidation.service';
import { PlannedShipmentsReader } from './services/planned-shipments.reader';
import { ConsolidationBoardReader } from './services/consolidation-board.reader';
import { OutboundPreparationController } from './outbound-preparation/outbound-preparation.controller';
import { OutboundPreparationManager } from './outbound-preparation/outbound-preparation.manager';
import { OutboundPreparationReader } from './outbound-preparation/outbound-preparation.reader';
import { OutboundPreparationService } from './outbound-preparation/outbound-preparation.service';
import { ConsolidationOptionsReader } from './services/consolidation-options.reader';
import { ConsolidationOptionsService } from './services/consolidation-options.service';
import { ConsolidationProgressReader } from './services/consolidation-progress.reader';
import { ConsolidationProgressService } from './services/consolidation-progress.service';
import { SupplierHandoffService } from './supplier-shipment/supplier-handoff.service';
import { SupplierSheetApplyService } from './supplier-shipment/supplier-sheet-apply.service';
import { SupplierHandoffListReader } from './supplier-shipment/supplier-handoff-list.reader';
import { SupplierShipmentQueueReader } from './supplier-shipment/supplier-shipment-queue.reader';
import { DirectShipCancelNoticeService } from './direct-ship-cancel-notice/direct-ship-cancel-notice.service';
import { DirectShipCancelNoticeReader } from './direct-ship-cancel-notice/direct-ship-cancel-notice.reader';
import { DirectShipCancelNoticeManager } from './direct-ship-cancel-notice/direct-ship-cancel-notice.manager';
import { FulfillmentProgressService } from './services/fulfillment-progress.service';
import { FulfillmentInvariantService } from './services/fulfillment-invariant.service';
import { FulfillmentReconciliationService } from './services/fulfillment-reconciliation.service';
import { ShipmentReservationService } from './services/shipment-reservation.service';
import { ShipmentPlanningService } from './services/shipment-planning.service';
import { OutboundBatchOrchestrator } from './services/outbound-batch-orchestrator.service';
import { BoxAllocationManager } from './services/box-allocation.manager';
import { BoxReturnService } from './services/box-return.service';
import { BoxWithdrawalService } from './services/box-withdrawal.service';
import { ShortPickExitService } from './services/short-pick-exit.service';
import { BatchInventorySessionService } from './services/batch-inventory-session.service';
import { BatchSessionRecoveryService } from './services/batch-session-recovery.service';
import { DiscretePickingStrategy } from './picking/discrete-picking.strategy';
import { PICKING_STRATEGIES, PickingStrategyRegistry } from './picking/picking-strategy.registry';
import { AggregateThenSortPickingStrategy } from './picking/aggregate-then-sort.strategy';
import { PickToTotePickingStrategy } from './picking/pick-to-tote.strategy';
import { ShipmentDispatchService } from './services/shipment-dispatch.service';
import { ShipmentDeliveryTrackingService } from './services/shipment-delivery-tracking.service';
import { CarrierTrackingPoller } from './services/carrier-tracking.poller';
import { CarrierTrackingChecker } from './carrier-tracking/carrier-tracking.checker';
import { CarrierTrackingManager } from './carrier-tracking/carrier-tracking.manager';
import { CarrierTrackingReader } from './carrier-tracking/carrier-tracking.reader';
import { ConsignmentWaybillReader } from './carrier-tracking/consignment-waybill.reader';
import { ConsignmentHandoverTargetReader } from './carrier-tracking/consignment-handover-target.reader';
import { ConsignmentHandoverManager } from './carrier-tracking/consignment-handover.manager';
import {
  CONSIGNMENT_HANDOVER_STORE,
  CONSIGNMENT_HANDOVER_TARGETS,
  CONSIGNMENT_HANDOVER_VIEWS,
} from './carrier-tracking/consignment-handover.ports';
import { ConsignmentHandoverDrizzleStore } from './carrier-tracking/consignment-handover.store';
import { ConsignmentHandoverViewReader } from './carrier-tracking/consignment-handover-view.reader';
import { CarrierTrackingService } from './carrier-tracking/carrier-tracking.service';
import { CarrierTrackingController } from './controllers/carrier-tracking.controller';
import { ShipmentShortPickService } from './services/shipment-short-pick.service';
import { ToteLifecycleService } from './services/tote-lifecycle.service';
import { ShipmentRecallService } from './services/shipment-recall.service';
import { LocationOutboundService } from './services/location-outbound.service';
import { LocationOutboundController } from './controllers/location-outbound.controller';
import { ReturnBinService } from './services/return-bin.service';
import { SimpleOutboundService } from './services/simple-outbound.service';
import { StationWaybillCommandsService } from './services/station-waybill-commands.service';
import { OutboundScanRejectionManager } from './scan-rejections/outbound-scan-rejection.manager';
import { OutboundRejectionInterceptor } from './scan-rejections/outbound-rejection.interceptor';
import { ShipmentWaybillReader } from './reader/shipment-waybill.reader';
import { BatchPickListReader } from './reader/batch-pick-list';
import { BatchPickListController } from './controllers/batch-pick-list.controller';
import { WaitingOrdersReader } from './reader/waiting-orders.reader';
import { ReadyShipmentsReader } from './reader/ready-shipments.reader';
import { ReadyShipmentsController } from './controllers/ready-shipments.controller';
import { WaitingOrdersController } from './controllers/waiting-orders.controller';
import { AllocationTierController } from './controllers/allocation-tier.controller';
import { StockHoldCurrentController } from './controllers/stock-hold-current.controller';
import { StockHoldCurrentReader } from './stock-hold/stock-hold-current.reader';
import { StockHoldReasonController } from './controllers/stock-hold-reason.controller';
import { StockHoldReasonReader } from './stock-hold/stock-hold-reason.reader';
import { StockHoldCommandController } from './controllers/stock-hold-command.controller';
import { AllocationExclusionManager } from './stock-hold/allocation-exclusion.manager';
import { ShipHoldManager } from './stock-hold/ship-hold.manager';
import { AllocationTierManager } from './allocation-tier/allocation-tier.manager';
import { AllocationTierReader } from './allocation-tier/allocation-tier.reader';
import { AllocationTierService } from './allocation-tier/allocation-tier.service';
import { StockAllocationJudge } from './stock-allocation/stock-allocation.judge';
import { DirectDeliveryController } from './controllers/direct-delivery.controller';
import { SupplierDeliveryConfirmationController } from './controllers/supplier-delivery-confirmation.controller';
import { SupplierDeliveryConfirmationManager } from './supplier-shipment/supplier-delivery-confirmation.manager';
import { SupplierDeliveryConfirmationReader } from './supplier-shipment/supplier-delivery-confirmation.reader';
import { SupplierDeliveryConfirmationService } from './supplier-shipment/supplier-delivery-confirmation.service';
import { OneOrderDirectManager } from './supplier-shipment/one-order-direct/one-order-direct.manager';
import { OneOrderDirectReader } from './supplier-shipment/one-order-direct/one-order-direct.reader';
import { OneOrderDirectService } from './supplier-shipment/one-order-direct/one-order-direct.service';
import { RefillPendingReader } from './reader/refill-pending.reader';
import { OutboundRefillController } from './controllers/outbound-refill.controller';
import { DraftBoxAmender } from './draft-box/draft-box-amender';
import { LineCompositionEditReader } from './line-composition-edit/line-composition-edit.reader';
import { LineCompositionEditManager } from './line-composition-edit/line-composition-edit.manager';
import { LineCompositionEditService } from './line-composition-edit/line-composition-edit.service';
import {
  MatchingExistingLinesController,
  SalesOrderLineCompositionController,
} from './line-composition-edit/line-composition-edit.controller';

// Controllers
import { FulfillmentsController } from './controllers/fulfillments.controller';
import { ShipmentController } from './controllers/shipment.controller';
import { SimpleOutboundController } from './controllers/simple-outbound.controller';
import { ConsolidationController } from './controllers/consolidation.controller';
import { DirectShipController } from './controllers/direct-ship.controller';
import { LocationOptimizationController } from './controllers/location-optimization.controller';
import { FulfillmentOperationController, ShipmentPlanningController } from './controllers/shipment-planning.controller';
import { OutboundBatchV2Controller } from './controllers/outbound-batch-v2.controller';
import { PickingCommandV2Controller, PickingV2Controller } from './controllers/picking-v2.controller';
import { ReturnBinController } from './controllers/return-bin.controller';
import { ToteController } from './controllers/tote.controller';
import { ShipmentTrackingController } from './controllers/shipment-tracking.controller';
import { ShipmentShortPickController } from './controllers/shipment-short-pick.controller';
import { ShipmentRecallController, ShipmentRecallOperationController } from './controllers/shipment-recall.controller';

@Module({
  imports: [
    // FULFILLMENT_STREAM Kafka producer (공용 OutboxDispatcher 가 발행 — ADR-0029 §5-1)
    // INVENTORY_STREAM publisher는 InventoryModule이 전역으로 등록
    // CHANNEL_ORDERS_COMMAND_STREAM: «다시 확인» 명령(#1016 6번 행). 선언이 기동 때 토픽도 만든다
    EventsModule.forApp({
      publishes: [
        FULFILLMENT_STREAM,
        CORE_ORDER_STREAM,
        SHIPMENT_STREAM,
        FULFILLMENT_V2_STREAM,
        CHANNEL_ORDERS_COMMAND_STREAM,
      ],
      serviceName: 'almondyoung',
      enableDLQ: true,
    }),

    // DbService, ScheduleModule, StockEventService
    CoreInventoryModule,

    // BarcodeService, UnifiedReservationService, AuditService
    SharedModule,

    // StockAllocationSettler (배정 맞추기)
    StockAllocationModule,

    // ProductSkuMappingService (FO 생성 시 SKU 조회 + 스냅샷)
    ProductMatchingModule,

    // SalesOrdersService (SO 취소), SalesOrderQueryService (SO/라인 조회)
    SalesOrderModule,

    ProductSellableQuantityModule,

    WarehouseModule,
    // 출고불가 상자의 들어올 예정 — 보충 제안과 같은 공급 파이프라인
    StockProjectionModule,
    FulfillmentOrderCreationBacklogModule,

    // FulfillmentCommandService(fulfillment/waybill 양쪽 공유)
    FulfillmentCommandModule,
    // WaybillService(운송장 발급/조회) — 방향 반전: FulfillmentModule → WaybillModule(spec §12.1)
    WaybillModule,
  ],
  controllers: [
    SimpleOutboundController,
    LocationOutboundController,
    FulfillmentsController,
    OutboundBatchV2Controller,
    BatchPickListController,
    WaitingOrdersController,
    ReadyShipmentsController,
    AllocationTierController,
    StockHoldCurrentController,
    StockHoldReasonController,
    StockHoldCommandController,
    DirectDeliveryController,
    SupplierDeliveryConfirmationController,
    PickingV2Controller,
    PickingCommandV2Controller,
    ToteController,
    ReturnBinController,
    ShipmentController,
    ConsolidationController,
    OutboundPreparationController,
    DirectShipController,
    LocationOptimizationController,
    ShipmentPlanningController,
    FulfillmentOperationController,
    ShipmentTrackingController,
    CarrierTrackingController,
    ShipmentShortPickController,
    ShipmentRecallController,
    ShipmentRecallOperationController,
    OutboundRefillController,
    SalesOrderLineCompositionController,
    MatchingExistingLinesController,
  ],
  providers: [
    // Core fulfillment services
    FulfillmentsService,
    FulfillmentOrderCreationBacklogWorker,
    AvailabilityService,
    PoliciesService,

    // Outbound process services
    PickingProcessService,
    ShipmentDispatchService,
    ShipmentDeliveryTrackingService,
    SupplierDeliveryConfirmationManager,
    SupplierDeliveryConfirmationReader,
    SupplierDeliveryConfirmationService,
    CarrierTrackingPoller,
    CarrierTrackingChecker,
    CarrierTrackingReader,
    ConsignmentWaybillReader,
    // 위탁 송장 전달 기록 — 라우트는 권한·전달 방식이 정해진 뒤 붙인다
    { provide: CONSIGNMENT_HANDOVER_STORE, useClass: ConsignmentHandoverDrizzleStore },
    { provide: CONSIGNMENT_HANDOVER_TARGETS, useClass: ConsignmentHandoverTargetReader },
    { provide: CONSIGNMENT_HANDOVER_VIEWS, useClass: ConsignmentHandoverViewReader },
    ConsignmentHandoverManager,
    StockHoldCurrentReader,
    StockHoldReasonReader,
    AllocationExclusionManager,
    ShipHoldManager,
    CarrierTrackingManager,
    CarrierTrackingService,
    ShipmentShortPickService,
    ShipmentRecallService,
    ToteLifecycleService,
    ConsolidationService,
    ConsolidationBoardReader,
    OutboundPreparationReader,
    OutboundPreparationManager,
    OutboundPreparationService,
    PlannedShipmentsReader,
    ConsolidationOptionsReader,
    ConsolidationOptionsService,
    ConsolidationProgressReader,
    ConsolidationProgressService,
    SupplierShipmentQueueReader,
    SupplierHandoffListReader,
    SupplierHandoffService,
    SupplierSheetApplyService,
    DirectShipCancelNoticeService,
    DirectShipCancelNoticeReader,
    DirectShipCancelNoticeManager,
    FulfillmentProgressService,
    FulfillmentInvariantService,
    FulfillmentReconciliationService,
    ShipmentReservationService,
    ShipmentPlanningService,
    BoxAllocationManager,
    BoxWithdrawalService,
    ShortPickExitService,
    BoxReturnService,
    OutboundBatchOrchestrator,
    BatchInventorySessionService,
    BatchSessionRecoveryService,
    DiscretePickingStrategy,
    AggregateThenSortPickingStrategy,
    PickToTotePickingStrategy,
    SimpleOutboundService,
    StationWaybillCommandsService,
    OutboundScanRejectionManager,
    OutboundRejectionInterceptor,
    LocationOutboundService,
    ReturnBinService,
    ShipmentWaybillReader,
    BatchPickListReader,
    WaitingOrdersReader,
    ReadyShipmentsReader,
    StockAllocationJudge,
    AllocationTierReader,
    AllocationTierManager,
    AllocationTierService,
    OneOrderDirectReader,
    OneOrderDirectManager,
    OneOrderDirectService,
    RefillPendingReader,
    DraftBoxAmender,
    LineCompositionEditReader,
    LineCompositionEditManager,
    LineCompositionEditService,
    {
      provide: PICKING_STRATEGIES,
      useFactory: (
        discrete: DiscretePickingStrategy,
        aggregateThenSort: AggregateThenSortPickingStrategy,
        pickToTote: PickToTotePickingStrategy,
      ) => [discrete, aggregateThenSort, pickToTote],
      inject: [DiscretePickingStrategy, AggregateThenSortPickingStrategy, PickToTotePickingStrategy],
    },
    PickingStrategyRegistry,
  ],
  exports: [
    FulfillmentProgressService,
    FulfillmentInvariantService,
    FulfillmentReconciliationService,
    ShipmentReservationService,
    ShipmentPlanningService,
    OutboundBatchOrchestrator,
    BatchInventorySessionService,
    BatchSessionRecoveryService,
    DiscretePickingStrategy,
    AggregateThenSortPickingStrategy,
    PickToTotePickingStrategy,
    PickingStrategyRegistry,
    // 리컨실러 25번(대기 중 합포장 재개)이 쓴다
    ConsolidationService,
    // 주문 편집 관문(order-edit)의 «합치기» 처리기가 후보 판정을 쓴다
    ConsolidationOptionsReader,
    // 주문 편집 관문(order-edit)의 «직배로 넘기기» 처리기가 쓴다
    OneOrderDirectManager,
    // 주문 편집 관문(order-edit)의 «배정 순위» 처리기가 쓴다
    AllocationTierReader,
    AllocationTierManager,
    // «상품 바꾸기»(라인 구성) 처리기가 쓴다
    LineCompositionEditService,
    LineCompositionEditReader,
  ],
})
export class FulfillmentModule {}
