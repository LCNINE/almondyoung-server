import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbService, type TxFor } from '@app/db';
import { inboxEvents } from '../../schema';
import { eq, ne, and, or, gt, lte, inArray, sql } from 'drizzle-orm';
import { v7 } from 'uuid';
import { PimMedusaSyncService } from './pim-medusa-sync.service';
import { MembershipMedusaSyncService } from './membership-medusa-sync.service';
import { FirebaseMembershipSyncService } from './firebase-membership-sync.service';
import { CustomerLifecycleMedusaSyncService } from './customer-lifecycle-medusa-sync.service';
import { MedusaClient } from './medusa.client';
import { AlmondAuthClient } from '../almond-auth/almond-auth.client';
import { MembershipServiceClient } from '../../services/membership-service.client';
import { EventChainService, generateMessageId } from '@app/events';
import { tryProductLifecycleLock } from './product-lifecycle-lock';
import { SlowRetryInboxError } from './slow-retry.error';
import { isTransientMedusaError } from './transient-error';
import type { PimActiveVersionChangedEvent, ChannelAdapterSchema } from '../../types';
import type {
  CategoryChangedPayload,
  ProductMasterDeletedPayload,
  ProductPublishOrigin,
} from '@packages/event-contracts/streams/product.stream';
import type { ProductSellableQuantityChangedPayload } from '@packages/event-contracts/streams/inventory.stream';
import type { MembershipStatusChangedPayload } from '@packages/event-contracts/streams/membership.stream';
import type {
  Cafe24LinkedPayload,
  Cafe24UnlinkedPayload,
  UserDeletedPayload,
} from '@packages/event-contracts/streams/user.stream';

const PRODUCT_MASTER_LIFECYCLE_EVENT_TYPES = ['ProductMasterActiveVersionChanged', 'ProductMasterDeleted'] as const;

const INBOX_WORKER_EVENT_TYPES = [
  'ProductMasterActiveVersionChanged',
  'ProductMasterDeleted',
  'CategoryChanged',
  'ProductSellableQuantityChanged',
  'MembershipStatusChanged',
  'Cafe24Linked',
  'Cafe24Unlinked',
  'FirebaseMembershipSynced',
  'UserUpdated',
  'UserDeleted',
] as const;

/**
 * 한 번의 배치 작업이 수만 건을 만들어내는 이벤트. 클레임 순서에서 뒤로 밀린다.
 * 여기 넣을 기준: 지연돼도 "반영이 늦을 뿐" 인가? 고객이 즉시 체감하면 넣지 않는다.
 */
const BULK_EVENT_TYPES = ['ProductSellableQuantityChanged'] as const;

/**
 * 대량 작업이 낸 이벤트임을 표시하는 origin 값. eventType 만으로는 갈리지 않는
 * 경우 — 같은 `ProductMasterActiveVersionChanged` 라도 단건 UI 게시는 고객이
 * 즉시 체감하고 임포트 일괄게시는 아니다 — 를 위해 존재한다.
 * 값 판단 기준은 BULK_EVENT_TYPES 와 같다: 지연돼도 "반영이 늦을 뿐" 인가?
 */
const BULK_ORIGINS: readonly ProductPublishOrigin[] = ['bulk_import'];

/**
 * 어떤 적체에도 맨 앞에서 처리하는 이벤트. 후순위 레인만으로는 직원의 단건 상품 수정이
 * 수십 건 쌓일 때 멤버십 할인 반영이 몇 시간씩 밀렸다. 하루 몇 건이라 다른 이벤트를 굶기지 않는다.
 */
const URGENT_EVENT_TYPE = 'MembershipStatusChanged';

/**
 * 한 inbox 핸들러가 슬롯을 물 수 있는 최대 시간.
 *
 * 채택 배치(variant ≤ 4, 25건)의 실측 호출시간이 약 0.73초, 측정 전체에서 최악이던
 * 조합이 22초였다 (설계 스펙 §3). 60초는 최악값의 약 3배다.
 *
 * 이 값은 동시성 1 전환의 선행조건이다. Medusa SDK 에 요청 타임아웃 훅이 없어
 * undici 기본값(300초)에 걸려 있었고, 동시성 2 에서는 한 요청이 멈춰도 절반이
 * 살아있지만 1 에서는 전면 정지가 된다.
 */
export const INBOX_HANDLER_TIMEOUT_MS = 60_000;

const PRODUCT_LIFECYCLE_LOCK_RETRY_MS = 5_000;

const inboxEventOccurrence = sql`coalesce(${inboxEvents.eventOccurredAt}, ${inboxEvents.createdAt})`;

function occurrenceOfInboxEvent(id: string) {
  // timestamp without time zone 비교를 DB 안에서 끝내 로컬 TZ 영향을 피한다.
  return sql`(select coalesce(e.event_occurred_at, e.created_at) from inbox_events e where e.id = ${id})`;
}

type ProductLifecycleResult =
  | { outcome: 'deferred' | 'superseded' | 'processed' | 'stale' }
  | { outcome: 'failed'; error: unknown };

type InboxWorkerEventType = (typeof INBOX_WORKER_EVENT_TYPES)[number];
type InboxEventRecord = Omit<typeof inboxEvents.$inferSelect, 'payload' | 'metadata'> & {
  payload: any;
  metadata: Record<string, any> | null;
};
type InboxWorkerEventRecord = Omit<InboxEventRecord, 'eventType'> & { eventType: InboxWorkerEventType };

function isProductMasterLifecycleEvent(
  eventType: string,
): eventType is (typeof PRODUCT_MASTER_LIFECYCLE_EVENT_TYPES)[number] {
  return (PRODUCT_MASTER_LIFECYCLE_EVENT_TYPES as readonly string[]).includes(eventType);
}

function isInboxWorkerEventType(eventType: string): eventType is InboxWorkerEventType {
  return (INBOX_WORKER_EVENT_TYPES as readonly string[]).includes(eventType);
}

@Injectable()
export class InboxWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InboxWorkerService.name);
  private isRunning = false;
  private isStopping = false;
  private isClaiming = false;
  private inFlightHandlers = 0;
  private readonly inFlightEventIds = new Set<string>();
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private readonly handlerStartIntervalMs: number;
  private readonly maxConcurrentHandlers: number;
  private readonly processingLeaseMs: number;
  private readonly shutdownDrainMs: number;
  private readonly maxRetries: number;
  private readonly slowMaxRetries: number;
  private readonly handlerTimeoutMs: number;

  constructor(
    private readonly dbService: DbService<ChannelAdapterSchema>,
    private readonly syncService: PimMedusaSyncService,
    private readonly membershipSyncService: MembershipMedusaSyncService,
    private readonly firebaseMembershipSyncService: FirebaseMembershipSyncService,
    private readonly customerLifecycleSyncService: CustomerLifecycleMedusaSyncService,
    private readonly medusaClient: MedusaClient,
    private readonly almondAuthClient: AlmondAuthClient,
    private readonly membershipServiceClient: MembershipServiceClient,
    private readonly configService: ConfigService,
    private readonly eventChainService: EventChainService,
  ) {
    this.maxConcurrentHandlers = this.readPositiveIntConfig('INBOX_MAX_CONCURRENT_HANDLERS', 1);
    this.handlerStartIntervalMs = this.readPositiveIntConfig('INBOX_HANDLER_START_INTERVAL_MS', 10000);
    this.processingLeaseMs = this.readPositiveIntConfig('INBOX_PROCESSING_LEASE_MS', 15 * 60 * 1000);
    this.shutdownDrainMs = this.readNonNegativeIntConfig('INBOX_SHUTDOWN_DRAIN_MS', 25000);
    this.maxRetries = this.readPositiveIntConfig('INBOX_MAX_RETRIES', 5);
    this.slowMaxRetries = this.readPositiveIntConfig('INBOX_SLOW_MAX_RETRIES', 30);
    this.handlerTimeoutMs = this.readPositiveIntConfig('INBOX_HANDLER_TIMEOUT_MS', INBOX_HANDLER_TIMEOUT_MS);
  }

  async onModuleInit() {
    this.logger.log('Starting Inbox Worker...');
    this.start();
  }

  start() {
    if (this.isRunning && !this.isStopping) {
      this.logger.warn('Inbox worker is already running');
      return;
    }

    this.isRunning = true;
    this.isStopping = false;
    void this.tryStartNextHandler();
    this.intervalId = setInterval(() => {
      void this.tryStartNextHandler();
    }, this.handlerStartIntervalMs);

    this.logger.log(
      `Inbox worker started (handlerStartIntervalMs=${this.handlerStartIntervalMs}ms, ` +
        `maxConcurrentHandlers=${this.maxConcurrentHandlers}, processingLeaseMs=${this.processingLeaseMs}ms, ` +
        `shutdownDrainMs=${this.shutdownDrainMs}ms, maxRetries=${this.maxRetries}, ` +
        `handlerTimeoutMs=${this.handlerTimeoutMs}ms)`,
    );
  }

  async stop(): Promise<void> {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isStopping = true;
    this.isRunning = false;
    await this.drainInFlightHandlers();
    this.logger.log('Inbox worker stopped');
  }

  private readPositiveIntConfig(key: string, defaultValue: number): number {
    return this.readIntConfig(key, defaultValue, { min: 1 });
  }

  private readNonNegativeIntConfig(key: string, defaultValue: number): number {
    return this.readIntConfig(key, defaultValue, { min: 0 });
  }

  private readIntConfig(key: string, defaultValue: number, options: { min: number }): number {
    const raw = this.configService.get<string | number | undefined>(key);
    if (raw === undefined || raw === null || raw === '') {
      return defaultValue;
    }

    const value = Number(raw);
    if (!Number.isInteger(value) || value < options.min) {
      throw new Error(`Invalid ${key}: expected integer >= ${options.min}, received ${raw}`);
    }

    return value;
  }

  private async tryStartNextHandler(): Promise<void> {
    if (!this.isRunning || this.isStopping || this.isClaiming) {
      return;
    }

    if (this.inFlightHandlers >= this.maxConcurrentHandlers) {
      return;
    }

    this.isClaiming = true;
    try {
      const event = await this.claimNextInboxEvent();
      if (!event) {
        return;
      }

      this.inFlightHandlers += 1;
      this.inFlightEventIds.add(event.id);
      this.logger.debug(
        `Claimed inbox event: ${event.id} (type=${event.eventType}, attempts=${event.attempts}, ` +
          `inFlight=${this.inFlightHandlers}/${this.maxConcurrentHandlers})`,
      );
      void this.runClaimedEvent(event);
    } catch (error) {
      this.logger.error('Failed to claim inbox event', this.getErrorStack(error));
    } finally {
      this.isClaiming = false;
    }
  }

  private async claimNextInboxEvent(): Promise<InboxWorkerEventRecord | null> {
    const inFlightIds = [...this.inFlightEventIds];
    const workerEventTypesSql = sql.join(
      [...INBOX_WORKER_EVENT_TYPES].map((eventType) => sql`${eventType}`),
      sql`, `,
    );
    const lifecycleEventTypesSql = sql.join(
      PRODUCT_MASTER_LIFECYCLE_EVENT_TYPES.map((eventType) => sql`${eventType}`),
      sql`, `,
    );
    // 대량 백필성 이벤트는 뒤로 보낸다. 재고 재계산 한 번이 수만 건을 쏟아내는데,
    // 순수 FIFO 면 그 뒤에 들어온 멤버십·배송·주문취소가 큐 길이만큼 지연된다
    // (2026-07-21: 17,604건 적체 → 분당 6건 처리라 멤버십 1건이 이틀 대기).
    // 재고 이벤트는 늦어도 "반영이 늦을 뿐"이지만, 멤버십·배송은 고객이 즉시 체감한다.
    const bulkEventTypesSql = sql.join(
      BULK_EVENT_TYPES.map((eventType) => sql`event_type = ${eventType}`),
      sql` OR `,
    );
    // 출처가 대량인 행도 같은 후순위 레인으로 보낸다. origin 은 payload 가 아니라
    // metadata 에서 읽는다 — ORDER BY 표현식은 LIMIT 1 이어도 후보 행 전부에 대해
    // 계산되는데, payload 는 full snapshot 이라 TOAST 압축해제가 매 틱 붙는다.
    //
    // COALESCE 가 핵심이다. 빼면 마커 없는 행에서 `false OR NULL` = NULL 이 되고,
    // NULL 은 ASC 정렬에서 맨 뒤로 간다 — 정상 이벤트가 통째로 후순위로 밀려
    // 이 강등이 고치려던 문제가 정확히 반대 방향으로 발생한다. 에러는 안 난다.
    // metadata 가 NULL 인 행(옛 컨슈머가 쓴 행)도 같은 경로로 흡수된다.
    const bulkOriginsSql = sql.join(
      BULK_ORIGINS.map((origin) => sql`COALESCE(metadata->>'origin', '') = ${origin}`),
      sql` OR `,
    );
    const excludeInFlightSql =
      inFlightIds.length > 0
        ? sql`AND id NOT IN (${sql.join(
            inFlightIds.map((eventId) => sql`${eventId}`),
            sql`, `,
          )})`
        : sql.empty();

    const rows = await this.dbService.db.execute<InboxWorkerEventRecord>(sql`
      UPDATE ${inboxEvents}
      SET
        status = 'processing',
        attempts = attempts + 1,
        next_attempt_at = NOW() + (${this.processingLeaseMs}::integer * interval '1 millisecond'),
        metadata = CASE
          WHEN event_type IN (${lifecycleEventTypesSql})
          THEN COALESCE(metadata, '{}'::jsonb)
            || jsonb_build_object('productLifecycleClaimId', ${v7()}::text)
            || CASE WHEN status = 'processing' OR attempts > 0
              THEN '{"productLifecycleOutcomeUncertain": true}'::jsonb ELSE '{}'::jsonb END
          ELSE metadata
        END,
        error_message = NULL
      WHERE id = (
        SELECT id
        FROM ${inboxEvents}
        WHERE event_type IN (${workerEventTypesSql})
          AND (
            (status = 'pending' AND next_attempt_at <= NOW())
            OR (status = 'processing' AND next_attempt_at <= NOW())
          )
          ${excludeInFlightSql}
        ORDER BY (event_type <> ${URGENT_EVENT_TYPE}), (${bulkEventTypesSql} OR ${bulkOriginsSql}), created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING
        id,
        event_type AS "eventType",
        aggregate_type AS "aggregateType",
        aggregate_id AS "aggregateId",
        partition_key AS "partitionKey",
        payload,
        metadata,
        status,
        attempts,
        next_attempt_at AS "nextAttemptAt",
        error_message AS "errorMessage",
        event_occurred_at AS "eventOccurredAt",
        created_at AS "createdAt",
        published_at AS "publishedAt",
        failed_at AS "failedAt"
    `);

    return rows[0] ?? null;
  }

  private async runClaimedEvent(event: InboxWorkerEventRecord): Promise<void> {
    try {
      await this.processInboxEvent(event);
    } catch (error) {
      this.logger.error(`Unhandled inbox event processing error: ${event.id}`, this.getErrorStack(error));
    } finally {
      this.inFlightEventIds.delete(event.id);
      this.inFlightHandlers = Math.max(0, this.inFlightHandlers - 1);
    }
  }

  private async drainInFlightHandlers(): Promise<void> {
    if (this.inFlightHandlers === 0 || this.shutdownDrainMs === 0) {
      return;
    }

    const deadline = Date.now() + this.shutdownDrainMs;
    while (this.inFlightHandlers > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (this.inFlightHandlers > 0) {
      this.logger.warn(
        `Inbox worker shutdown drain timed out with ${this.inFlightHandlers} handler(s) still in flight`,
      );
    }
  }

  // 단일 inbox 이벤트 처리
  private async processInboxEvent(event: InboxWorkerEventRecord): Promise<void> {
    const chainId = event.metadata?.chainId ?? v7();
    const eventId = event.metadata?.messageId ?? generateMessageId();

    if (isProductMasterLifecycleEvent(event.eventType)) {
      await this.processProductLifecycleEvent(event, chainId, eventId);
      return;
    }

    try {
      await this.withHandlerTimeout(
        this.eventChainService.runWithChain(chainId, eventId, () => this.doProcessInboxEvent(event)),
        `inbox handler ${event.id} (${event.eventType})`,
      );
    } catch (error) {
      // doProcessInboxEvent 는 자체 catch 로 handleFailure 를 부르므로, 여기 도달하는 것은
      // 타임아웃(또는 그 catch 밖에서 터진 예외)뿐이다. 슬롯을 놓아주고 재시도로 넘긴다.
      await this.handleFailure(event, error);
    }
  }

  private async processProductLifecycleEvent(
    event: InboxWorkerEventRecord,
    chainId: string,
    eventId: string,
  ): Promise<void> {
    const masterId = event.aggregateId;
    let timedOut = false;

    try {
      const work = this.eventChainService.runWithChain(chainId, eventId, () =>
        this.dbService.db.transaction(async (tx): Promise<ProductLifecycleResult> => {
          if (timedOut) return { outcome: 'stale' };

          if (!(await tryProductLifecycleLock(tx, masterId))) {
            return { outcome: 'deferred' };
          }

          const [claim] = await tx
            .select({ id: inboxEvents.id })
            .from(inboxEvents)
            .where(this.productLifecycleClaim(event))
            .limit(1);
          if (!claim || timedOut) return { outcome: 'stale' };

          if (await this.findNewerEvent(event, tx)) {
            return { outcome: 'superseded' };
          }
          if (timedOut) return { outcome: 'stale' };

          const options = {
            tx,
            hasUncertainPriorSync: () => this.hasUncertainPriorProductSync(tx, event),
          };

          try {
            if (event.eventType === 'ProductMasterDeleted') {
              await this.syncService.handleProductMasterDeleted(event.payload as ProductMasterDeletedPayload, options);
            } else {
              await this.syncService.handleActiveVersionChanged(event.payload as PimActiveVersionChangedEvent, options);
            }
          } catch (error) {
            // 정상적으로 기록한 매핑의 실패 정보는 커밋하고 Inbox 실패 처리는 바깥에서 한다.
            return { outcome: 'failed', error };
          }

          return { outcome: 'processed' };
        }),
      );

      const result = await this.withHandlerTimeout(work, `inbox handler ${event.id} (${event.eventType})`, () => {
        timedOut = true;
      });
      if (result.outcome === 'failed') throw result.error;
      if (result.outcome === 'stale') return;

      // 상태 갱신은 타임아웃 경쟁을 끝낸 이 경로에서만 한다. 배경 작업은 매핑만 마친다.
      if (result.outcome === 'deferred') {
        await this.applyClaimedUpdate(event, event.attempts, {
          status: 'pending',
          attempts: event.attempts - 1,
          nextAttemptAt: new Date(Date.now() + PRODUCT_LIFECYCLE_LOCK_RETRY_MS),
        });
        return;
      }

      const superseded = result.outcome === 'superseded';
      const applied = await this.applyClaimedUpdate(event, event.attempts, {
        status: 'published',
        publishedAt: new Date(),
        ...(superseded
          ? { errorMessage: `Superseded by newer event (aggregateId: ${masterId})` }
          : { metadata: sql`${inboxEvents.metadata} - 'productLifecycleOutcomeUncertain'` }),
      });

      if (applied) {
        this.logger.log(superseded ? `Inbox event superseded: ${event.id}` : `Inbox event processed: ${event.id}`);
      }
    } catch (error) {
      this.logger.error(`Failed to process inbox event: ${event.id}`, this.getErrorStack(error));
      await this.handleFailure(event, error);
    }
  }

  /** 타임아웃은 실행 슬롯만 반환한다. 상품 Lock 트랜잭션은 원래 작업이 끝날 때까지 유지된다. */
  private withHandlerTimeout<T>(work: Promise<T>, label: string, onTimeout?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(new Error(`${label} timed out after ${this.handlerTimeoutMs}ms`));
      }, this.handlerTimeoutMs);
      timer.unref?.();
    });

    return Promise.race([work, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    }) as Promise<T>;
  }

  private async hasUncertainPriorProductSync(
    tx: TxFor<ChannelAdapterSchema>,
    event: InboxEventRecord,
  ): Promise<boolean> {
    const [prior] = await tx
      .select({ id: inboxEvents.id })
      .from(inboxEvents)
      .where(
        and(
          eq(inboxEvents.aggregateId, event.aggregateId),
          ne(inboxEvents.id, event.id),
          eq(inboxEvents.eventType, 'ProductMasterActiveVersionChanged'),
          inArray(sql`${inboxEvents.payload}->>'changeReason'`, ['published', 'rollback']),
          lte(inboxEventOccurrence, occurrenceOfInboxEvent(event.id)),
          or(
            and(gt(inboxEvents.attempts, 0), inArray(inboxEvents.status, ['pending', 'processing', 'failed'])),
            // 실패하거나 Lease 가 만료된 공개는 이후 superseded 가 되어도 결과가 불명확하다.
            eq(sql`${inboxEvents.metadata}->>'productLifecycleOutcomeUncertain'`, 'true'),
          ),
        ),
      )
      .limit(1);

    return !!prior;
  }

  private async findNewerEvent(
    event: InboxEventRecord,
    db: Pick<TxFor<ChannelAdapterSchema>, 'select'> = this.dbService.db,
  ) {
    const [newerEvent] = await db
      .select({ id: inboxEvents.id })
      .from(inboxEvents)
      .where(
        and(
          eq(inboxEvents.aggregateId, event.aggregateId),
          ne(inboxEvents.id, event.id),
          inArray(inboxEvents.eventType, this.getSupersedingEventTypes(event.eventType)),
          gt(inboxEventOccurrence, occurrenceOfInboxEvent(event.id)),
          inArray(inboxEvents.status, this.getSupersedingStatuses(event.eventType)),
        ),
      )
      .limit(1);

    return newerEvent;
  }

  private async doProcessInboxEvent(event: InboxEventRecord): Promise<void> {
    const eventId = event.id;
    const eventType = event.eventType;
    const aggregateId = event.aggregateId;

    try {
      this.logger.debug(`Processing inbox event: ${eventId} (type: ${eventType})`);

      const newerEvent = await this.findNewerEvent(event);

      if (newerEvent) {
        // 더 최신 이벤트가 있으므로 현재 이벤트는 스킵
        await this.dbService.db
          .update(inboxEvents)
          .set({
            status: 'published',
            publishedAt: new Date(),
            errorMessage: `Superseded by newer event (aggregateId: ${aggregateId})`,
          })
          .where(eq(inboxEvents.id, eventId));

        this.logger.log(`Inbox event superseded: ${eventId} (newer event exists for ${aggregateId})`);
        return;
      }

      if (!isInboxWorkerEventType(eventType)) {
        throw new Error(`Unsupported inbox event type: ${eventType}`);
      }

      // Route based on event type
      switch (eventType) {
        case 'CategoryChanged':
          const categoryPayload: CategoryChangedPayload = event.payload;
          await this.syncService.handleCategoryChanged(categoryPayload);
          break;

        case 'ProductSellableQuantityChanged':
          const sellableQuantityPayload: ProductSellableQuantityChangedPayload = event.payload;
          await this.syncService.handleProductSellableQuantityChanged(sellableQuantityPayload);
          break;

        case 'MembershipStatusChanged':
          const membershipPayload: MembershipStatusChangedPayload = event.payload;
          await this.membershipSyncService.handleMembershipStatusChanged(membershipPayload);
          break;

        case 'Cafe24Linked': {
          const linkedPayload: Cafe24LinkedPayload = event.payload;
          const { active, remainingDays } = await this.almondAuthClient.getMembershipDetail(
            linkedPayload.cafe24MemberId,
          );
          // 뉴 아몬드영(membership service + Medusa)이 SSOT.
          // Firebase가 활성이면 멤버십 서비스에 구독 지급 → MembershipStatusChanged 이벤트 → Medusa 동기화 (기존 경로).
          // Firebase가 비활성이거나 이미 활성 구독이 있으면 no-op.
          if (active && remainingDays) {
            await this.membershipServiceClient.grantIfNoActiveMembership(
              linkedPayload.userId,
              remainingDays,
              'cafe24_migration',
            );
          }
          break;
        }

        case 'Cafe24Unlinked': {
          const unlinkedPayload: Cafe24UnlinkedPayload = event.payload;
          await this.firebaseMembershipSyncService.syncByFirebase(unlinkedPayload.cafe24MemberId, false);
          break;
        }

        case 'FirebaseMembershipSynced': {
          const syncedPayload: { cafe24MemberId: string; active: boolean } = event.payload;
          await this.firebaseMembershipSyncService.syncByFirebase(syncedPayload.cafe24MemberId, syncedPayload.active);
          break;
        }

        case 'UserUpdated': {
          // 소비자가 email 있는 것만 inbox 에 넣는다 — payload 는 { userId, email } 이다.
          const emailPayload: { userId: string; email: string } = event.payload;
          await this.customerLifecycleSyncService.handleUserUpdated(emailPayload);
          break;
        }

        case 'UserDeleted': {
          const deletedPayload: UserDeletedPayload = event.payload;
          await this.customerLifecycleSyncService.handleUserDeleted(deletedPayload);
          break;
        }

        default:
          throw new Error(`Unsupported inbox event type: ${eventType}`);
      }

      // 성공 처리
      await this.dbService.db
        .update(inboxEvents)
        .set({
          status: 'published',
          publishedAt: new Date(),
        })
        .where(eq(inboxEvents.id, eventId));

      this.logger.log(`Inbox event processed: ${eventId}`);
    } catch (error) {
      this.logger.error(`Failed to process inbox event: ${eventId}`, this.getErrorStack(error));

      // 실패 처리 (재시도 로직)
      await this.handleFailure(event, error);
    }
  }

  private getSupersedingEventTypes(eventType: string): string[] {
    if (isProductMasterLifecycleEvent(eventType)) {
      return [...PRODUCT_MASTER_LIFECYCLE_EVENT_TYPES];
    }

    return [eventType];
  }

  private getSupersedingStatuses(eventType: string): string[] {
    if (isProductMasterLifecycleEvent(eventType)) {
      return ['pending', 'processing', 'published', 'failed'];
    }

    return ['pending', 'processing'];
  }

  // 실패 처리: 재시도 횟수 증가 + 백오프 + DLQ
  //
  // SlowRetryInboxError 는 "선행 조건 미충족"(예: Medusa 고객이 첫 로그인 전이라 미존재)이라
  // 기본 스케줄(지수백오프 수 회, 약 1분)로는 절대 성공할 수 없다. 이 타입만 재시도 한도를
  // 늘리고 백오프를 1시간으로 캡해 하루 가까이 기다린다 — 그 사이 고객이 로그인하면 성공하고,
  // 끝내 실패하면 02:30 전체 정합화 크론이 백스톱이다.
  //
  // Medusa 5xx 도 같은 스케줄로 보낸다. 재기동 공백이 기본 30초를 넘기면 이벤트가 failed 로
  // 굳는데, 되살리는 크론은 product-not-found 만 줍는다.
  private async handleFailure(event: InboxEventRecord, error: unknown): Promise<void> {
    const eventId = event.id;
    const errorMessage = this.getErrorMessage(error);
    const attempts = Number.isInteger(event.attempts) && event.attempts > 0 ? event.attempts : 1;
    const slowRetry = error instanceof SlowRetryInboxError || isTransientMedusaError(error);
    const retryLimit = slowRetry ? this.slowMaxRetries : this.maxRetries;
    const uncertainty = isProductMasterLifecycleEvent(event.eventType)
      ? { metadata: sql`${inboxEvents.metadata} || '{"productLifecycleOutcomeUncertain": true}'::jsonb` }
      : {};

    if (attempts >= retryLimit) {
      // 최대 재시도 횟수 초과 → failed (DLQ)
      const applied = await this.applyFailureUpdate(event, attempts, {
        ...uncertainty,
        status: 'failed',
        attempts,
        errorMessage,
        failedAt: new Date(),
      });
      if (!applied) return;

      this.logger.error(`Inbox event failed permanently: ${eventId}`);
    } else {
      const backoffMs = slowRetry
        ? Math.min(Math.pow(2, attempts) * 1000, 60 * 60 * 1000)
        : Math.pow(2, attempts) * 1000;
      const nextAttemptAt = new Date(Date.now() + backoffMs);

      const applied = await this.applyFailureUpdate(event, attempts, {
        ...uncertainty,
        status: 'pending',
        attempts,
        errorMessage,
        nextAttemptAt,
      });
      if (!applied) return;

      this.logger.warn(
        `Inbox event retry scheduled: ${eventId} (attempts: ${attempts}, next: ${nextAttemptAt.toISOString()})`,
      );
    }
  }

  private productLifecycleClaim(event: InboxEventRecord) {
    // 경합으로 attempts 를 되돌리면 같은 시도 횟수가 재사용될 수 있다.
    return and(
      eq(inboxEvents.id, event.id),
      eq(inboxEvents.status, 'processing'),
      eq(inboxEvents.attempts, event.attempts),
      eq(sql`${inboxEvents.metadata}->>'productLifecycleClaimId'`, event.metadata?.productLifecycleClaimId ?? ''),
    );
  }

  private async applyClaimedUpdate(
    event: InboxEventRecord,
    claimedAttempts: number,
    values: Partial<typeof inboxEvents.$inferInsert>,
  ): Promise<boolean> {
    const [updated] = await this.dbService.db
      .update(inboxEvents)
      .set(values)
      .where(
        isProductMasterLifecycleEvent(event.eventType)
          ? this.productLifecycleClaim(event)
          : and(eq(inboxEvents.id, event.id), eq(inboxEvents.attempts, claimedAttempts)),
      )
      .returning({ id: inboxEvents.id });

    return !!updated;
  }

  private async applyFailureUpdate(
    event: InboxEventRecord,
    claimedAttempts: number,
    values: Partial<typeof inboxEvents.$inferInsert>,
  ): Promise<boolean> {
    const applied = await this.applyClaimedUpdate(event, claimedAttempts, values);
    if (!applied) {
      this.logger.warn(`Stale failure ignored: inbox event ${event.id} no longer owns attempt ${claimedAttempts}`);
    }

    return applied;
  }

  async onModuleDestroy() {
    await this.stop();
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private getErrorStack(error: unknown): string {
    return error instanceof Error ? error.stack || error.message : String(error);
  }
}
