import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { loggerConfig } from '@app/shared/observability/logger.config';
import { ConfigModule } from '@nestjs/config';
import { AuthorizationModule, PermissionModule } from '@app/authorization';
import { DbModule } from '@app/db';
import { EventsModule, createKafkaConfigFromEnv } from '@app/events';
import { AdminKeywordController } from './admin-keyword.controller';
import { searchDbSchema } from './db/schema';
import { KeywordIssueRepository } from './keyword-issue.repository';
import { SearchKeywordOpsService } from './search-keyword-ops.service';
import { SearchController } from './search.controller';
import { ProductEventsConsumer } from './product-events.consumer';
import { ReviewEventsConsumer } from './review-events.consumer';
import { OpenSearchService } from './opensearch.service';
import { EmbeddingService } from './embedding.service';
import { ProductIndexService } from './product-index.service';
import { SpellCorrectionService } from './spell-correction.service';
import { SearchDictionaryRepository } from './dictionary/search-dictionary.repository';
import { AdminDictionaryController } from './dictionary/admin-dictionary.controller';
import { SearchDictionaryAdminService } from './dictionary/search-dictionary-admin.service';
import { SearchDictionaryManager } from './dictionary/search-dictionary.manager';
import { SearchDictionaryReader } from './dictionary/search-dictionary.reader';
import { SearchDictionaryService } from './query/search-dictionary.service';
import { CategoryNameIndexService } from './query/category-name-index.service';
import { SearchService } from './search.service';
import { InternalSalesController } from './internal-sales.controller';
import { HealthController } from './health.controller';
import { OpenSearchKeywordRepository } from './opensearch-keyword.repository';
import { SEARCH_KEYWORD_REPOSITORY } from './search-keyword.repository';
import { SearchKeywordService } from './search-keyword.service';
import { SearchClickController } from './behavior/search-click.controller';
import { SearchClickService } from './behavior/search-click.service';
import { SearchClickRepository } from './behavior/search-click.repository';
import { TenancyModule } from '@app/tenancy';

@Module({
  imports: [
    LoggerModule.forRoot(loggerConfig),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'apps/search/.env'],
    }),
    // 테넌트 목록·전환 모드. 틀리면 여기서 기동 거부 (@app/tenancy).
    TenancyModule,
    // 관리자 키워드 통계 라우트의 JwtAuthGuard 용. AUTH_SECRET 또는
    // OIDC_ISSUER_URL 둘 중 하나라도 없으면 부팅이 실패한다 (notification 판례 — 이
    // 서비스도 그 전까지 인증이 아예 없었다). 배포 env 는
    // deployments/lcnine/services/infra/services.ts 의 searchEnv 에서 주입한다.
    AuthorizationModule.forAuthOnly(),
    PermissionModule.forRoot({ service: 'search', tenancy: 'served-tenant' }),
    // 키워드 운영 상태(담당·메모) 테이블 전용 search 논리 DB. postgres.js 는 lazy 연결이라
    // DATABASE_URL 이 없어도 부팅은 되고, 이슈 라우트 첫 쿼리에서 실패한다.
    DbModule.forRoot({
      config: {
        connectionString: process.env.DATABASE_URL ?? '',
      },
      schema: searchDbSchema,
    }),
    // #510: Kafka 브로커가 있으면 DLQ 핸들러·추적 서비스·소비 정책을 등록한다.
    // forApp 은 provider 만 등록하고 connectMicroservice 를 부르지 않으므로
    // 두 번째 컨슈머를 만들지 않는다 — 소비 전송 배선은 main.ts 의 startConsumer 가 한다.
    // 조건부인 이유: createKafkaConfigFromEnv() 는 KAFKA_BROKERS 미설정 시 null 이라
    // 무조건 넣으면 브로커 없는 로컬에서 부팅 실패 (channel-adapter adapter.module.ts:112 판례).
    // main.ts 도 같은 조건으로 startConsumer 를 건너뛰므로 두 조건은 짝이다.
    ...(process.env.KAFKA_BROKERS
      ? [
          EventsModule.forApp({
            kafka: createKafkaConfigFromEnv()!,
            // 소비 스키마 검증 ON (플랜 Task 5-C, 2026-08-10).
            //
            // 이 앱을 막던 2개 이벤트(`ProductMasterActiveVersionChanged` ·
            // `ProductMasterDeleted`)는 core 카탈로그가 아웃박스로 내보내며 zod 를 우회했다.
            // 6-A 가 적재·발행 양쪽에 문을 달아 그 우회를 없앴고 둘 다 PROVEN 이 됐다.
            //
            // DLQ 메트릭은 스크레이프되지 않는다(`dlq.metrics.ts:10`) — 관측은 로그다.
            // 검증 실패는 `SchemaValidationInterceptor` 가 error 로 찍고 OTLP 로 Loki 에 간다.
            //
            // 되돌리기는 이 한 줄을 `false` 로 바꾸는 것이다.
            // 현황: `npm run audit:consume-validation -- search`
            policy: { validateOnConsume: true },
          }),
        ]
      : []),
  ],
  controllers: [
    SearchController,
    SearchClickController,
    AdminKeywordController,
    AdminDictionaryController,
    InternalSalesController,
    ProductEventsConsumer,
    ReviewEventsConsumer,
    HealthController,
  ],
  providers: [
    SearchService,
    OpenSearchService,
    EmbeddingService,
    ProductIndexService,
    SpellCorrectionService,
    SearchDictionaryRepository,
    SearchDictionaryReader,
    SearchDictionaryManager,
    SearchDictionaryAdminService,
    SearchDictionaryService,
    CategoryNameIndexService,
    SearchKeywordService,
    SearchKeywordOpsService,
    KeywordIssueRepository,
    OpenSearchKeywordRepository,
    SearchClickService,
    SearchClickRepository,
    {
      provide: SEARCH_KEYWORD_REPOSITORY,
      useExisting: OpenSearchKeywordRepository,
    },
  ],
})
export class SearchModule {}
