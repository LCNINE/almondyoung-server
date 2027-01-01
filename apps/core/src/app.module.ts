import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { DbModule } from '@app/db';
import { CronOnceModule } from '@app/cron-once';
import {
  AuthorizationModule,
  JwtAuthGuard,
  PermissionGuard,
  PermissionModule,
  piiMaskingProviders,
} from '@app/authorization';
import { OutboxPiiAccessRecorder } from '@app/authorization/recorders/outbox-pii-access.recorder';
import { coreLoggerConfig } from './platform/observability/core-logger.config';
import { validateAlmondyoungEnv } from './config/env.validation';
import { mergedSchema } from './platform/database/merged-schema';
import { AppController } from './app.controller';

import { CatalogModule } from './modules/catalog/catalog.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ProductMatchingModule } from './modules/product-matching/product-matching.module';
import { SalesOrderModule } from './modules/sales-order/sales-order.module';
import { FulfillmentModule } from './modules/fulfillment/fulfillment.module';
import { OrderEditModule } from './modules/order-edit/order-edit.module';
import { FulfillmentOutboxDispatchGateModule } from './modules/fulfillment/outbox/fulfillment-dispatch-gate.module';
import { WaybillModule } from './modules/fulfillment/waybill/waybill.module';
import { OrderProgressModule } from './modules/fulfillment/order-progress/order-progress.module';
import { OrderStepsModule } from './modules/fulfillment/order-steps/order-steps.module';
import { CoreEventFailuresModule } from './modules/event-failures/event-failures.module';
import { OrderReconcileModule } from './modules/fulfillment/order-reconcile/order-reconcile.module';
import { RefundWaitModule } from './modules/fulfillment/refund-wait/refund-wait.module';
import { LibraryModule } from './modules/library/library.module';
import { CustomerServiceModule } from './modules/customer-service/customer-service.module';
import { ArchiveModule } from './modules/archive/archive.module';
import { DemoModule } from './modules/demo/demo.module';
import { PrintOrderModule } from './modules/print-order/print-order.module';
import { PrintOrderAdminModule } from './modules/print-order/print-order-admin.module';
import { TenancyConfig, TenancyModule } from '@app/tenancy';
import { CoreOutboxTenantModule } from './platform/tenancy/core-outbox-tenant.module';
import { coreTenantDbRouter } from './platform/tenancy/core-tenant-db-router';
import { coreRequestTenantProviders } from './platform/tenancy/core-request-tenant.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateAlmondyoungEnv,
      envFilePath: ['.env', 'apps/core/.env'],
    }),
    // 테넌트 목록·전환 모드. 틀리면 여기서 기동 거부 (@app/tenancy).
    TenancyModule,
    // outbox 가 나갈 때 찍는 테넌트 = 접속한 DB 의 테넌트. 목록에 없는 DB 면 기동 거부.
    CoreOutboxTenantModule,
    LoggerModule.forRoot(coreLoggerConfig),
    // 크론 «주기당 한 번» 선점 (ADR-0036). SCHEDULE_ROOT 는 inventory.module 등이 이미 import 한다.
    CronOnceModule,
    DbModule.forRootAsync({
      useFactory: (configService: ConfigService) => ({
        connectionString: configService.get<string>('DATABASE_URL') ?? '',
      }),
      schema: mergedSchema,
      // ②(reject)면 테넌트마다 풀 하나, 맥락으로 고른다. ①(warn)이면 null — 위 DATABASE_URL 하나를 그대로 쓴다.
      router: {
        inject: [TenancyConfig, { token: ClsService, optional: true }],
        useFactory: coreTenantDbRouter,
      },
    }),
    AuthorizationModule.forAuthOnly(),
    PermissionModule.forRoot({ service: 'core', tenancy: 'per-token' }),
    // EventsModule.forApp 은 각 BC 모듈 내부에서 등록 (Catalog: PRODUCT_STREAM)

    CatalogModule,
    InventoryModule,
    ProductMatchingModule,
    SalesOrderModule,
    FulfillmentOutboxDispatchGateModule,
    FulfillmentModule,
    OrderEditModule,
    WaybillModule,
    OrderProgressModule,
    OrderStepsModule,
    OrderReconcileModule,
    RefundWaitModule,
    CoreEventFailuresModule,
    LibraryModule,
    CustomerServiceModule,
    ArchiveModule,
    PrintOrderModule,
    PrintOrderAdminModule,
    DemoModule.forEnvironment(),
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // 권한 판정 — 라우트 인가를 결정한다(설정으로 끌 수 없다). JwtAuthGuard 다음에 등록해야
    // request.user 가 채워진 뒤 역할을 본다(APP_GUARD 는 등록 순). 분류 표식이 없는 라우트는 거부한다.
    { provide: APP_GUARD, useClass: PermissionGuard },
    // 개인정보 표시 제한 — 다른 응답 인터셉터보다 바깥에서 최종 본문을 본다.
    ...piiMaskingProviders({ service: 'core', recorder: OutboxPiiAccessRecorder }),
    // 요청 문 — 토큰·내부 키 헤더·@Public 헤더로 테넌트 맥락을 정한다. DB 라우터가 그 맥락을 읽는다.
    ...coreRequestTenantProviders(),
  ],
})
export class AppModule {}
