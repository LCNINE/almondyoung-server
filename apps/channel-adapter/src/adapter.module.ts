import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  AuthorizationModule,
  JwtAuthGuard,
  PermissionGuard,
  PermissionModule,
  piiMaskingProviders,
  UnavailablePiiAccessRecorder,
} from '@app/authorization';
import { OutboxPiiAccessRecorder } from '@app/authorization/recorders/outbox-pii-access.recorder';
import { LoggerModule } from 'nestjs-pino';
import { loggerConfig } from '@app/shared/observability/logger.config';
import { HttpModule } from '@nestjs/axios';
import { SCHEDULE_ROOT } from '@app/shared/schedule/schedule-root';
import { CronOnceModule } from '@app/cron-once';
import { ClsModule } from 'nestjs-cls';
import {
  EventsModule,
  EventChainService,
  EventTrackingService,
  EventTraceApiModule,
  EventFailuresModule,
  LONG_OUTBOX_MAX_RETRIES,
  LONG_OUTBOX_RETRY_DELAYS_SECONDS,
  createKafkaConfigFromEnv,
  getPublisherToken,
  OutboxPublisher,
  StreamPublisher,
  type EventTransport,
  type StreamConfig,
} from '@app/events';
import { NaverSmartstoreAdapter } from './adapters/naver/naver-smartstore.adapter';
import { CoupangAdapter } from './adapters/coupang/coupang.adapter';

import { ChannelAdapterFactory } from './adapters/channel-adapter.factory';
import { SyncStatusService } from './services/sync-status.service';
import { ChannelAdapterController } from './controllers/channel-adapter.controller';
import { HealthController } from './controllers/health.controller';
import { SyncStatusController } from './controllers/sync-status.controller';
import { DbModule } from '@app/db';
import {
  CHANNEL_ADAPTER_STREAM,
  ORDER_STREAM,
  CORE_ORDER_STREAM,
  FULFILLMENT_STREAM,
  PRODUCT_STREAM,
  INVENTORY_STREAM,
  MEMBERSHIP_STREAM,
  USER_STREAM,
  PAYMENT_STREAM,
  SHIPMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  CHANNEL_ORDERS_COMMAND_STREAM,
  IAM_STREAM,
} from '@packages/event-contracts/streams';
import { ShipmentEventsConsumer } from './consumers/shipment-events.consumer';
import { UserEventConsumer } from './consumers/user-event.consumer';
import { PaymentEventsConsumer } from './consumers/payment-events.consumer';
import { channelAdapterSchema } from './schema';
import {
  CoupangOrderClient,
  CoupangReturnClient,
  CoupangExchangeClient,
  CoupangProductClient,
} from './adapters/coupang/clients';
import { NaverOrderClient } from './adapters/naver/clients/naver-order.client';
import { NaverClaimClient } from './adapters/naver/clients/naver-claim.client';
import { NaverProductClient } from './adapters/naver/clients/naver-product.client';
import { NaverAuthService } from './adapters/naver/clients/naver-auth.client';
import { ConfigModule } from '@nestjs/config';
import { validateChannelAdapterEnv } from './config/env.validation';
import { ChannelDataReader } from './services/channel-data.reader';
import { ChannelListingClient } from './services/clients/channel-listing.client';
import { SalesChannelClient } from './services/clients/sales-channel.client';
import { InboxService } from './services/inbox.service';
import { PollingChangeHashService } from './services/polling-change-hash.service';
import { ShipmentDispatchInboxWorker } from './services/shipment-dispatch-inbox.worker';

// PIM-Medusa 동기화 서비스
// PIMCLIENT: Removed to enforce MSA boundary - no sync calls between internal services
// import { PimClient } from './adapters/medusa/pim.client';
import { MedusaClient } from './adapters/medusa/medusa.client';
import { PimMedusaSyncService } from './adapters/medusa/pim-medusa-sync.service';
import { StorefrontRevalidateService } from './adapters/medusa/storefront-revalidate.service';
import { DeferredRevalidateService } from './adapters/medusa/deferred-revalidate.service';
import { CategoryEnsureMemoService } from './adapters/medusa/category-ensure-memo.service';
import { MembershipMedusaSyncService } from './adapters/medusa/membership-medusa-sync.service';
import { CustomerLifecycleMedusaSyncService } from './adapters/medusa/customer-lifecycle-medusa-sync.service';
import { PimProductEventConsumer } from './consumers/pim-product-event.consumer';
import { PimCategoryConsumer } from './consumers/pim-category.consumer';
import { ProductSellableQuantityConsumer } from './consumers/product-sellable-quantity.consumer';
import { LineReservationStateConsumer } from './consumers/line-reservation-state.consumer';
import { ReservationCutoverRepository } from './services/reservation-projection/reservation-cutover.repository';
import { ReservationProjectionService } from './services/reservation-projection/reservation-projection.service';
import { ReservationProjectionWorker } from './services/reservation-projection/reservation-projection.worker';
import { ReservationReconcileJob } from './services/reservation-projection/reservation-reconcile.job';
import { ReservationReconcileRunRepository } from './services/reservation-projection/reservation-reconcile-run.repository';
import { ReservationReconcileService } from './services/reservation-projection/reservation-reconcile.service';
import { ReservationReconcileRunsService } from './services/reservation-projection/reservation-reconcile-runs.service';
import { CoreLineReservationStateClient } from './services/clients/core-line-reservation-state.client';
import { SellableSettleGate } from './services/reservation-projection/sellable-settle-gate';
import { MembershipEventConsumer } from './consumers/membership-event.consumer';
import { PimMedusaMappingRepository } from './adapters/medusa/pim-medusa-mapping.repository';
import { InboxWorkerService } from './adapters/medusa/inbox-worker.service';
import { InboxFailedRevivalService } from './adapters/medusa/inbox-failed-revival.service';
import { FirebaseMembershipSyncService } from './adapters/medusa/firebase-membership-sync.service';
import { AlmondAuthClient } from './adapters/almond-auth/almond-auth.client';
import { UserServiceClient } from './services/user-service.client';
import { MembershipServiceClient } from './services/membership-service.client';
import { MembershipDailySyncService } from './services/membership-daily-sync.service';
import { CouponIssueReconciliationService } from './services/coupon-issue-reconciliation.service';
import { InternalMembershipController } from './controllers/internal-membership.controller';
import { OrderCollectionFailuresController } from './controllers/order-collection-failures.controller';
import { OrderCollectionController } from './controllers/order-collection.controller';
import { ChannelOrderSyncController } from './controllers/channel-order-sync.controller';
import { OrderReconcileFindingsController } from './controllers/order-reconcile-findings.controller';
import { MarketStockIssuesController } from './controllers/market-stock-issues.controller';
import { ReservationReconcileRunsController } from './controllers/reservation-reconcile-runs.controller';
import { OrderReconcileSweepController } from './controllers/order-reconcile-sweep.controller';
import { CoreSalesOrderLookupClient } from './services/clients/core-sales-order-lookup.client';
import { OrderReconcileFindingRepository } from './services/order-reconcile/order-reconcile-finding.repository';
import { ChannelOrderRedeliveryManager } from './services/order-reconcile/channel-order-redelivery.manager';
import { ChannelOrderReconcileManager } from './services/order-reconcile/channel-order-reconcile.manager';
import { ChannelOrderReconcileService } from './services/order-reconcile/channel-order-reconcile.service';
import { ChannelOrderReconcileJob } from './services/order-reconcile/channel-order-reconcile.job';
import { RECONCILE_ORDER_SOURCES } from './services/order-reconcile/reconcile-order-sources';
import { ChannelOrdersCommandConsumer } from './consumers/channel-orders-command.consumer';
import { ChannelDispatchOperationsController } from './controllers/channel-dispatch-operations.controller';
import { CHANNEL_ORDER_PROVIDER } from './services/order-collection/channel-order-provider.interface';
import { MedusaOrderSource } from './services/order-collection/medusa-order.source';
import { NaverOrderSource } from './services/order-collection/naver-order.source';
import { CollectedOrderReader } from './services/order-collection/collected-order.reader';
import { CoupangOrderSource } from './services/order-collection/coupang-order.source';
import { ChannelOrderTranslator } from './services/order-collection/channel-order.translator';
import { ChannelLineIdentityResolver } from './services/order-collection/channel-line-identity.resolver';
import { createOrderProvider } from './services/order-collection/translating-order.provider';
import { OrderCollectionFailureService } from './services/order-collection/order-collection-failure.service';
import { OrderCollectionRunService } from './services/order-collection/order-collection-run.service';
import { OrderCollectionStatusReader } from './services/order-collection/order-collection-status.reader';
import { OrderPollerOrchestrator } from './services/order-collection/order-poller.orchestrator';
import { MarketStockRepository } from './services/market-stock/market-stock.repository';
import { MarketOrderTracker } from './services/market-stock/market-order-tracker';
import { MarketStockIssueReader } from './services/market-stock/market-stock-issue.reader';
import { MarketStockManager } from './services/market-stock/market-stock.manager';
import { MarketStockJob } from './services/market-stock/market-stock.job';
import { MarketStockSender } from './services/market-stock/market-stock.sender';
import { NaverStockWriter } from './services/market-stock/naver-stock.writer';
import { CoupangStockWriter } from './services/market-stock/coupang-stock.writer';
import { MarketQuantityClient } from './services/clients/market-quantity.client';
import { ChannelOrderCancelManager } from './services/order-cancel/channel-order-cancel.manager';
import { CustomerCancelApprover } from './services/order-cancel/customer-cancel-approver';
import { ChannelReturnSettleManager } from './services/order-cancel/channel-return-settle.manager';
import { ChannelReturnPrepayManager } from './services/order-cancel/channel-return-prepay.manager';
import { ChannelOrderCancelRepository } from './services/order-cancel/channel-order-cancel.repository';
import { EventTraceController } from './controllers/event-trace.controller';
import { EventFailuresController } from './controllers/event-failures.controller';
import { isSafeDemoMode } from './demo/demo-mode';
import { DemoController } from './demo/demo.controller';
import { DemoModeGuard } from './demo/demo-mode.guard';
import { DemoChannelDispatchMock } from './demo/demo-channel-dispatch.mock';
import { DEMO_RUN_REPOSITORY, DemoRunService } from './demo/demo-run.service';
import { DemoRunRepository } from './demo/demo-run.repository';
import { DemoDispatchOutcomeReader } from './demo/demo-dispatch-outcome.reader';
import { DemoCatalogClient } from './demo/demo-catalog.client';
import { TenancyModule } from '@app/tenancy';

const IS_SAFE_DEMO_MODE = isSafeDemoMode(process.env);

/**
 * `KAFKA_BROKERS` 가 없는 로컬 부팅에서 즉시 발행을 버리는 전송.
 *
 * `EventTransport` 는 발행 방향 한 메서드뿐이라(ADR-0029 §7) 스텁이 이 한 줄로 끝난다.
 * 아웃박스 적재는 이 전송을 지나지 않으므로 그대로 동작한다 — 로컬에서 이벤트 흐름을
 * 확인하려면 `event.outbox_events` 를 보면 된다.
 */
const DISCARDING_TRANSPORT: EventTransport = { send: () => Promise.resolve() };

/**
 * `KAFKA_BROKERS` 없는 부팅에서 publisher DI 를 채울 스트림들.
 *
 * `StreamConfig[]` 로 **명시 표기**한다. 이종 스트림 배열을 그냥 `.map` 하면 원소 타입이
 * 유니온으로 넓어져 `new StreamPublisher(...)` 의 제네릭 추론이 첫 원소에 고정되고 나머지가
 * 거부된다. `EventsModule.forApp({ publishes })` 도 같은 표기를 받는다.
 */
const NO_KAFKA_PUBLISHER_STREAMS: StreamConfig[] = [
  CHANNEL_ADAPTER_STREAM,
  ORDER_STREAM,
  CORE_ORDER_STREAM,
  USER_STREAM,
  PAYMENT_STREAM,
];

@Module({
  imports: [
    LoggerModule.forRoot(loggerConfig),
    ClsModule.forRoot({ global: true, middleware: { mount: false } }),
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateChannelAdapterEnv,
    }),
    // 테넌트 목록·전환 모드. 틀리면 여기서 기동 거부 (@app/tenancy).
    TenancyModule,
    SCHEDULE_ROOT, // ← Cron 활성화
    CronOnceModule,
    HttpModule,
    DbModule.forRoot({
      config: {
        // fallback 을 두지 않는다. `config/env.validation.ts` 가 DATABASE_URL 을 필수로
        // 강제하므로(z.string().url()) 값이 없으면 부팅이 죽는 게 옳다 — 조용히 다른 DB 에
        // 붙는 것보다 낫다. 여기 있던 하드코딩 Neon 문자열은 2026-08-08 제거했다.
        // `as string` 은 그 검증이 보장하는 불변식을 TS 에 알리는 용도다.
        connectionString: process.env.DATABASE_URL as string,
      },
      schema: { ...channelAdapterSchema },
    }),
    // 내부 호출용 `internal/*` 는 각자 공유키를 직접 검증하므로 @Public 로 빠진다.
    AuthorizationModule.forAuthOnly(),
    PermissionModule.forRoot({ service: 'channel-adapter', tenancy: 'served-tenant' }),
    EventTraceApiModule,
    // Kafka 환경변수가 있으면 실제 EventsModule 활성화 (로컬 개발 환경 제외)
    ...(process.env.KAFKA_BROKERS
      ? [
          EventsModule.forApp({
            publishes: [
              CHANNEL_ADAPTER_STREAM,
              ORDER_STREAM,
              CORE_ORDER_STREAM,
              FULFILLMENT_STREAM,
              PRODUCT_STREAM,
              INVENTORY_STREAM,
              MEMBERSHIP_STREAM,
              USER_STREAM,
              PAYMENT_STREAM,
              SHIPMENT_STREAM,
              FULFILLMENT_V2_STREAM,
              IAM_STREAM,
            ],
            serviceName: 'channel-adapter',
            kafka: createKafkaConfigFromEnv()!,
            // 공용 아웃박스를 켠다 (ADR-0029 §5-1, Task 6-C-3). 이것이 `OutboxPublisher`
            // (적재기)와 `OutboxDispatcher`(발행기)를 등록한다. 이 목록이 이미
            // CHANNEL_ADAPTER_STREAM · ORDER_STREAM 을 담고 있으므로 디스패처의 publisherMap
            // 이 회수 대상 두 토픽을 처음부터 안다 — core 가 6-C-2 에서 겪은
            // `No publisher found for topic` 은 여기서 발생하지 않는다.
            enableOutbox: true,
            // 굳기 전 약 2시간 버티고, 같은 주문의 순서를 지킨다 (#1016 7번, 스펙 D4·§8.2).
            // 순서는 이 앱이 outbox 로 적재하는 주문 생애 토픽만 — 이유는 `OutboxConfig.sequencedTopics` 주석.
            outbox: {
              retryDelaysSeconds: LONG_OUTBOX_RETRY_DELAYS_SECONDS,
              maxRetries: LONG_OUTBOX_MAX_RETRIES,
              sequencedTopics: [ORDER_STREAM.topic.topic],
            },
            validation: {
              validateOnPublish: true,
              throwOnValidationError: true,
            },
            // 소비 정책 (ADR-0029 §1 — 정책은 도출 불가한 사실이라 선언이 맞다).
            //
            // Task 7 이전에는 이 앱만 선언 자리가 없어(`forConsumerModule` 미호출) providers
            // 배열에 `EVENTS_CONSUMER_POLICY` 를 손으로 등록하고 있었다. 그 자리를 `forApp`
            // 이 흡수했다 — `forConsumerModule` 을 피한 이유였던 필수 `streams` 인자가
            // 사라졌기 때문이다.
            //
            // 소비 스키마 검증 ON (플랜 Task 5-C, 2026-08-10). 이 앱을 막던 4개
            // 이벤트(`MembershipStatusChanged` · `ProductMasterActiveVersionChanged` ·
            // `ProductMasterDeleted` · `CategoryChanged`)는 아웃박스로 나가며 zod 를 우회했는데,
            // 6-A 가 적재·발행 양쪽에 문을 달아 그 우회를 없앴다. 34개가 전부 SAFE(11) 또는
            // PROVEN(23) 이다.
            //
            // 소비하는 34개는 전부 내부 발행이다 — 외부 payload 는 HTTP 로 들어와 이 앱이
            // *발행측*에서 정규화한다. 남은 위험은 외부성이 아니라 outbox 우회였고 닫혔다.
            //
            // 앱 중 blast radius 가 가장 크다 — 핸들러 34개 · 도출 토픽 9개. DLQ 메트릭은
            // 스크레이프되지 않으므로(`dlq.metrics.ts:10`) 관측은 로그다.
            //
            // 되돌리기는 이 한 줄을 `false` 로 바꾸는 것이다.
            // 현황: `npm run audit:consume-validation -- channel-adapter`
            policy: { validateOnConsume: true },
          }),
          // outbox 디스패처가 있는 분기에서만 선다(#1016 7·8번) — 컨슈머 실패가 `.dlq` 대신 DB 로 간다.
          // 보류(같은 순서 키 지키기)는 이 앱이 소비하는 주문 생애 토픽만 — 이유는 `EventFailuresOptions.sequencedTopics` 주석.
          EventFailuresModule.forRoot({
            sequencedTopics: [
              CHANNEL_ORDERS_COMMAND_STREAM.topic.topic,
              FULFILLMENT_V2_STREAM.topic.topic,
              SHIPMENT_STREAM.topic.topic,
              PAYMENT_STREAM.topic.topic,
            ],
          }),
        ]
      : []),
  ],
  controllers: [
    EventTraceController,
    ...(process.env.KAFKA_BROKERS ? [EventFailuresController] : []),
    HealthController,
    SyncStatusController,
    ShipmentEventsConsumer,
    ChannelDispatchOperationsController,
    ...(IS_SAFE_DEMO_MODE
      ? [DemoController]
      : [
          ChannelAdapterController,
          InternalMembershipController,
          PimProductEventConsumer,
          PimCategoryConsumer,
          ProductSellableQuantityConsumer,
          LineReservationStateConsumer,
          MembershipEventConsumer,
          UserEventConsumer,
          PaymentEventsConsumer,
          OrderCollectionFailuresController,
          OrderCollectionController,
          ChannelOrderSyncController,
          OrderReconcileFindingsController,
          ReservationReconcileRunsController,
          MarketStockIssuesController,
          OrderReconcileSweepController,
          ChannelOrdersCommandConsumer,
        ]),
  ],
  providers: [
    // 이 서비스도 공용 ALB 와일드카드로 인터넷에 노출돼 있는데 인증이 전혀 없었다.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // 권한 판정 — 라우트 인가를 결정한다(설정으로 끌 수 없다). 인증 가드 뒤에 둔다.
    { provide: APP_GUARD, useClass: PermissionGuard },
    // 개인정보 표시 제한 — 다른 응답 인터셉터보다 바깥에서 최종 본문을 본다.
    ...piiMaskingProviders({
      service: 'channel-adapter',
      recorder: process.env.KAFKA_BROKERS ? OutboxPiiAccessRecorder : UnavailablePiiAccessRecorder,
    }),
    SyncStatusService,
    ...(!IS_SAFE_DEMO_MODE
      ? [
          ChannelAdapterFactory,
          NaverSmartstoreAdapter,
          CoupangAdapter,
          CoupangOrderClient,
          CoupangReturnClient,
          CoupangExchangeClient,
          CoupangProductClient,
          NaverOrderClient,
          NaverClaimClient,
          NaverProductClient,
          NaverAuthService,
        ]
      : []),

    // 🆕 리팩토링된 레이어 클래스들
    ...(!IS_SAFE_DEMO_MODE ? [ChannelDataReader] : []),

    // PIM 매핑 조회 클라이언트
    ...(!IS_SAFE_DEMO_MODE ? [ChannelListingClient] : []),
    SalesChannelClient,

    // 계류 주문 서비스

    // 주문 이벤트 발행 서비스

    // Inbox 패턴 서비스 (발행은 공용 StreamPublisher.enqueue — ADR-0029 §5-1)
    InboxService,
    ShipmentDispatchInboxWorker,

    // 폴링 dedupe (외부 데이터 변경 감지)
    PollingChangeHashService,

    // PIM-Medusa 동기화
    // PIMCLIENT: Removed to enforce MSA boundary
    // PimClient,
    ...(!IS_SAFE_DEMO_MODE
      ? [
          MedusaClient,
          PimMedusaSyncService,
          StorefrontRevalidateService,
          MembershipMedusaSyncService,
          CustomerLifecycleMedusaSyncService,
          PimProductEventConsumer,
          PimCategoryConsumer,
          ProductSellableQuantityConsumer,
          MembershipEventConsumer,
          PimMedusaMappingRepository,
          DeferredRevalidateService,
          CategoryEnsureMemoService,
          InboxWorkerService,
          ReservationCutoverRepository,
          SellableSettleGate,
          ReservationProjectionService,
          ReservationProjectionWorker,
          ReservationReconcileJob,
          ReservationReconcileRunRepository,
          ReservationReconcileService,
          ReservationReconcileRunsService,
          CoreLineReservationStateClient,
          ChannelOrderCancelRepository,
          ChannelOrderCancelManager,
          CustomerCancelApprover,
          ChannelReturnSettleManager,
          ChannelReturnPrepayManager,
        ]
      : []),

    // 주문 수집 (ADR-0031: source 는 채널 원어, 번역·식별·격리는 공용)
    ...(!IS_SAFE_DEMO_MODE
      ? [
          ChannelLineIdentityResolver,
          ChannelOrderTranslator,
          MedusaOrderSource,
          NaverOrderSource,
          CollectedOrderReader,
          CoupangOrderSource,
          {
            provide: CHANNEL_ORDER_PROVIDER,
            // 채널이 늘면 source 를 하나 더 만들어 이 배열에 더한다. 번역기는 공유한다.
            useFactory: (
              translator: ChannelOrderTranslator,
              medusa: MedusaOrderSource,
              naver: NaverOrderSource,
              coupang: CoupangOrderSource,
            ) => [
              createOrderProvider(medusa, translator),
              createOrderProvider(naver, translator),
              createOrderProvider(coupang, translator),
            ],
            inject: [ChannelOrderTranslator, MedusaOrderSource, NaverOrderSource, CoupangOrderSource],
          },
        ]
      : [{ provide: CHANNEL_ORDER_PROVIDER, useValue: [] }]),
    OrderPollerOrchestrator,
    // 오케스트레이터가 주입받으므로 데모 모드에서도 등록한다 (#1246)
    MarketStockRepository,
    MarketOrderTracker,
    CoreSalesOrderLookupClient,
    OrderCollectionFailureService,
    ...(!IS_SAFE_DEMO_MODE ? [OrderCollectionStatusReader, OrderCollectionRunService] : []),

    // 마켓에 보낼 재고를 매분 정해 남기고, `MARKET_STOCK_ACT_CHANNELS` 의 채널에는 보낸다 (#1246)
    ...(!IS_SAFE_DEMO_MODE
      ? [
          MarketQuantityClient,
          NaverStockWriter,
          CoupangStockWriter,
          MarketStockSender,
          MarketStockManager,
          MarketStockJob,
          MarketStockIssueReader,
        ]
      : []),

    // 채널 주문 대사 (#1016 45번). source 는 «since 이후 갱신 전부»를 주는 열린 질의만 — 지금은 Medusa.
    ...(!IS_SAFE_DEMO_MODE
      ? [
          {
            provide: RECONCILE_ORDER_SOURCES,
            useFactory: (medusa: MedusaOrderSource) => [medusa],
            inject: [MedusaOrderSource],
          },
          OrderReconcileFindingRepository,
          ChannelOrderRedeliveryManager,
          ChannelOrderReconcileManager,
          ChannelOrderReconcileService,
          ChannelOrderReconcileJob,
        ]
      : []),

    // Firebase 멤버십 동기화
    ...(!IS_SAFE_DEMO_MODE
      ? [
          AlmondAuthClient,
          UserServiceClient,
          MembershipServiceClient,
          FirebaseMembershipSyncService,
          MembershipDailySyncService,
          CouponIssueReconciliationService,
          InboxFailedRevivalService,
        ]
      : [
          DemoModeGuard,
          DemoChannelDispatchMock,
          DemoDispatchOutcomeReader,
          DemoCatalogClient,
          DemoRunRepository,
          { provide: DEMO_RUN_REPOSITORY, useExisting: DemoRunRepository },
          DemoRunService,
        ]),

    // Event Chain Tracking (환경 무관하게 항상 등록)
    EventChainService,
    EventTrackingService,

    // Kafka 환경변수 없을 때(로컬): publisher DI 를 채운다.
    //
    // **`NullEventPublisher` 를 여기서 없앴다 (Task 6-C-3).** 그 클래스는 `publishEvent` /
    // `publishEvents` 만 가진 오리-타이핑 스텁이었는데, 주입 지점의 타입은
    // `PublisherFor<typeof S>` 였다 — 문자열 토큰 뒤라 구조 불일치가 컴파일에 잡히지 않는
    // **DI 거짓말**이다. 회수가 그것을 실증했다: 아웃박스 적재는 `enqueue` 를 부르는데 스텁에
    // 그 메서드가 없어 로컬에서 `TypeError` 가 났을 것이다.
    //
    // no-op 으로 때울 수 없는 이유가 있다 — `OrderPollerOrchestrator` 는 `wms_order_mappings`
    // insert 와 **같은 트랜잭션**에서 적재한다. 적재가 조용히 사라지면 매핑만 남아 그 주문은
    // "수집됨" 으로 굳고 **영영 재발행되지 않는다.**
    //
    // 그래서 스텁 대신 **진짜 `StreamPublisher`** 를 no-op 전송으로 세운다. 아웃박스 적재는
    // 실제로 일어나고(검증·envelope 조립 포함) 즉시 발행만 버려진다. 로컬에는 디스패처가
    // 없으므로 행은 `PENDING` 으로 남는다 — 옛 경로가 행을 넣고 스텁 발행으로 `published`
    // 처리하던 것보다 정직하다.
    ...(!process.env.KAFKA_BROKERS
      ? [
          // 적재기. `EventsModule.forApp` 이 없는 분기라 여기서 직접 등록한다.
          { provide: OutboxPublisher, useClass: OutboxPublisher },
          // 토큰 문자열을 손으로 적지 않는다 — 형식의 소유자는 `publisher-token.ts` 한 곳이며
          // (ADR-0029 §4), 손으로 적은 사본은 형식이 바뀌어도 조용히 어긋난다. 계약 상수에서
          // 도출하면 `forApp({publishes})` 목록과 이 목록이 같은 출처를 갖는다.
          ...NO_KAFKA_PUBLISHER_STREAMS.map((stream) => ({
            provide: getPublisherToken(stream.topic.topic),
            useFactory: (outboxWriter: OutboxPublisher) =>
              new StreamPublisher(
                DISCARDING_TRANSPORT,
                stream,
                'channel-adapter',
                { validateOnPublish: true, throwOnValidationError: true },
                undefined,
                undefined,
                outboxWriter,
              ),
            inject: [OutboxPublisher],
          })),
        ]
      : []),
  ],
})
export class AdapterModule {}
