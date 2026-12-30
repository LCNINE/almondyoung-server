// apps/notification/src/dispatcher/dispatcher.module.ts
import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { INTERNAL_KEY_ENV } from '@app/authorization';
import { UserContactClient } from '@app/shared';
import { BullModule } from '@nestjs/bull';
import { DbModule } from '@app/db';
import { EventsModule } from '@app/events';
import { SharedModule } from '../shared/shared.module';

import { ProviderModule } from '../provider/provider.module';
import { TemplateModule } from '../template/template.module';
import { NotificationDispatcherService } from './services/notification-dispatcher.service';
import { NotificationController } from './controllers/notification.controller';
import { UserNotificationHistoryReader } from './services/user-notification-history.reader';
import { EventController } from './controllers/event.controller';
import { InternalNotificationController } from './controllers/internal-notification.controller';
import { UserEventConsumer } from './handlers/user-event.consumer';
import { OrderEventConsumer } from './handlers/order-event.consumer';
import { WalletEventConsumer } from './handlers/wallet-event.consumer';
import { MembershipEventConsumer } from './handlers/membership-event.consumer';
import { UgcEventConsumer } from './handlers/ugc-event.consumer';
import { InteriorQuoteMailCleaner } from './services/interior-quote-mail.cleaner';
import { InteriorEventConsumer } from './handlers/interior-event.consumer';
// Redis가 있을 때만 NotificationProcessorModule import
// TypeScript에서는 조건부 import가 어려우므로, 런타임에 에러가 발생할 수 있습니다.
// 대신 NotificationProcessorModule 내부에서 Redis 체크를 수행합니다.

@Module({
  imports: [
    DbModule,
    HttpModule,
    ProviderModule,
    TemplateModule,
    SharedModule,
    // 소비만 하는 앱이다 — `publishes` 가 없다. 구독 토픽은 `@On` 에서 도출되고
    // (`startConsumer`), groupId 는 `main.ts` 가 준다. 옛 `forConsumerModule` 은 그 둘을
    // 여기서도 받았지만 어느 쪽도 쓰지 않았다 (ADR-0029 §1).
    EventsModule.forApp({
      policy: {
        // HTTP 요청과 충돌하지 않는다. 이 앱은 하이브리드(Fastify + Kafka 소비자)라
        // 2025-11 에 한 번 거기서 깨졌고(`e52e252ad8`) 그때 이 플래그를 꺼 둔 것인데,
        // 그 고장은 이틀 뒤 `8bdfdb0686` 이 고쳤다. 지금 방어선은 두 겹이다 —
        // `startConsumer` 가 인터셉터를 마이크로서비스 스코프로만 붙이고(ADR-0029 §8),
        // 그 위에 `getType() === 'http'` 가드가 있다
        // (`libs/events/src/interceptors/schema-validation.interceptor.spec.ts` 가 고정). #611
        validateOnConsume: true,
      },
    }),
    // Redis가 있으면 NotificationProcessorModule import
    // 주의: @Processor 데코레이터가 있으면 모듈 로드 시점에 큐를 찾으려고 하므로
    // Redis가 없으면 이 모듈을 import하지 않아야 합니다.
    // TypeScript에서는 조건부 import가 어려우므로, 주석 처리하고
    // NotificationDispatcherService에서 직접 발송하도록 처리합니다.
    // ...(process.env.REDIS_HOST ? [NotificationProcessorModule] : []),
  ],
  controllers: [
    NotificationController,
    EventController,
    InternalNotificationController,
    UserEventConsumer,
    OrderEventConsumer,
    WalletEventConsumer,
    MembershipEventConsumer,
    UgcEventConsumer,
    InteriorEventConsumer,
  ],
  providers: [
    NotificationDispatcherService,
    UserNotificationHistoryReader,
    InteriorQuoteMailCleaner,
    UserContactClient,
    { provide: INTERNAL_KEY_ENV, useValue: 'NOTIFICATION_INTERNAL_KEY' },
  ],
  exports: [NotificationDispatcherService],
})
export class DispatcherModule {}
