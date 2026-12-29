import { WarehouseOperationConflict } from './warehouse-operation-contract';
import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { and, eq, lt } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import {
  assertOperationKeyUsable,
  attemptWork,
  lockOperationKey,
  REJECTED_BY_SYSTEM,
  rememberRejection,
  type WorkOutcome,
} from './operation-key-guard';

/**
 * 요청 본문 지문. 키 정렬 정규화는 하지 않는다 — 같은 클라이언트의 재전송은 직렬화가
 * 동일하고, 오탐(직렬화 상이)은 409로만 귀결되어 안전한 방향 (스펙 §4.1).
 */
export function computeRequestHash(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

@Injectable()
export class InventoryIdempotencyService {
  private static readonly RETENTION_DAYS = 30;
  private readonly logger = new Logger(InventoryIdempotencyService.name);

  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  /**
   * 요청(핸들러) 단위 멱등 래퍼 — 스펙 §4.2.
   * 신규 키: handler 실행 후 반환값을 같은 tx 에서 response 로 저장(throw 시 키까지 롤백).
   * 중복 키: 본문 해시 일치 시 저장 응답 replay, 불일치 시 409.
   * 동시 중복은 UNIQUE(endpoint,key) INSERT 의 행 락 대기로 직렬화된다.
   * 계약: handler 는 null/undefined 로 resolve 하면 안 된다 — response null 은 "처리 중" 표식이라 완료 replay 가 영구 409 가 된다.
   * `rememberRejection`: 업무가 거절되면 그 키를 기억해, 늦게 온 같은 요청을 반영하지 않는다. 부르는 쪽이 `tx` 를 넘기면
   * 커밋을 바깥이 정하므로 기억하지 않는다.
   */
  async withIdempotency<T>(
    endpoint: string,
    key: string,
    requestBody: unknown,
    handler: (tx: DbTx) => Promise<T>,
    tx?: DbTx,
    options: { rememberRejection?: boolean } = {},
  ): Promise<T> {
    const remember = !tx && options.rememberRejection === true;
    const requestHash = computeRequestHash(requestBody);
    const t = wmsTables.inventoryIdempotencyRequests;
    const outcome = await this.dbService.run(async (trx): Promise<WorkOutcome<T>> => {
      await assertOperationKeyUsable(trx, key);
      const inserted = await trx
        .insert(t)
        .values({ endpoint, key, requestHash })
        .onConflictDoNothing({ target: [t.endpoint, t.key] })
        .returning({ id: t.id });

      if (inserted.length > 0) {
        const outcome = remember ? await attemptWork(trx, handler) : { result: await handler(trx) };

        if ('rejection' in outcome) {
          await trx.delete(t).where(eq(t.id, inserted[0].id));
          await rememberRejection(trx, key);

          return outcome;
        }

        const { result } = outcome;
        if (result == null) {
          throw new Error('withIdempotency handler must not resolve null/undefined — response null 은 처리 중 표식');
        }
        await trx.update(t).set({ response: result }).where(eq(t.id, inserted[0].id));
        return outcome;
      }

      const [existing] = await trx
        .select()
        .from(t)
        .where(and(eq(t.endpoint, endpoint), eq(t.key, key)))
        .limit(1);
      // 스펙 §4.2: hash 불일치("키 재사용")를 처리 중 판정보다 먼저 검사한다 — 다른 본문으로
      // 키를 재사용한 요청은 처리 중 여부와 무관하게 항상 재사용 오류로 귀결돼야 한다.
      if (existing && existing.requestHash !== requestHash) {
        if (endpoint.endsWith('.v2')) throw new WarehouseOperationConflict('OPERATION_PAYLOAD_MISMATCH');
        throw new ConflictError(`idempotencyKey 재사용: 같은 키로 다른 요청 본문 (${endpoint}, key=${key})`);
      }
      // ON CONFLICT 가 빈 결과 = 경쟁 tx 커밋 완료 → READ COMMITTED 에서 row 가시.
      // 미가시(경쟁 tx 진행 중 등 이례 상황)면 처리 중으로 간주.
      if (!existing || existing.response === null) {
        if (endpoint.endsWith('.v2')) throw new WarehouseOperationConflict('OPERATION_IN_PROGRESS');
        throw new ConflictError(`동일 요청이 처리 중입니다: ${endpoint} (key=${key})`);
      }
      // jsonb round-trip 값 — 저장 시점 handler 반환값과 동형이라는 계약. jsonb 조회 타입이
      // unknown 이라 캐스트 불가피 (정당화 주석, CLAUDE.md 타입 규칙)
      return { result: existing.response as T };
    }, tx);

    return this.unwrap(outcome);
  }

  /**
   * 요청 기록 없이 원장 이벤트의 키로만 중복을 거르는 조정(v1). 반영된 키는 그 이벤트를 돌려주고,
   * 거절한 키는 기억해 늦게 온 같은 요청을 반영하지 않는다.
   */
  async withStockEventKey(
    key: string,
    handler: (tx: DbTx) => Promise<{ eventId: string | null }>,
  ): Promise<{ eventId: string | null }> {
    const events = wmsTables.stockEvents;
    const outcome = await this.dbService.run(async (trx): Promise<WorkOutcome<{ eventId: string | null }>> => {
      await lockOperationKey(trx, key);

      const [applied] = await trx.select({ id: events.id }).from(events).where(eq(events.idempotencyKey, key)).limit(1);

      if (applied) return { result: { eventId: applied.id } };

      await assertOperationKeyUsable(trx, key);

      const outcome = await attemptWork(trx, handler);

      if ('rejection' in outcome) await rememberRejection(trx, key);

      return outcome;
    });

    return this.unwrap(outcome);
  }

  /** 끝난 요청이 저장해 둔 응답. 없거나 처리 중이면 null. */
  async readResponse<T>(endpoint: string, key: string, tx: DbTx): Promise<T | null> {
    const t = wmsTables.inventoryIdempotencyRequests;
    const [saved] = await tx
      .select({ response: t.response })
      .from(t)
      .where(and(eq(t.endpoint, endpoint), eq(t.key, key)))
      .limit(1);

    // withIdempotency 의 재생과 같은 계약 — 저장한 값은 그 endpoint 핸들러의 반환값이다.
    return (saved?.response ?? null) as T | null;
  }

  private unwrap<T>(outcome: WorkOutcome<T>): T {
    if ('rejection' in outcome) throw outcome.rejection;

    return outcome.result;
  }

  /** 멱등 기록 보존 크론 — 재전송 방어 window(30일) 초과분 정리. 야간 03:30 KST (스펙 §6). */
  @CronOnce('30 3 * * *', { name: 'inventory-idempotency-purge', timeZone: 'Asia/Seoul' })
  async purgeExpired(): Promise<number> {
    const cutoff = new Date(Date.now() - InventoryIdempotencyService.RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const { abandonedBy, abandonedAt, operationKey } = wmsTables.abandonedOperationKeys;
    const { deleted, rejected } = await this.dbService.run(async (trx) => ({
      deleted: await trx
        .delete(wmsTables.inventoryIdempotencyRequests)
        .where(lt(wmsTables.inventoryIdempotencyRequests.createdAt, cutoff))
        .returning({ id: wmsTables.inventoryIdempotencyRequests.id }),
      rejected: await trx
        .delete(wmsTables.abandonedOperationKeys)
        .where(and(eq(abandonedBy, REJECTED_BY_SYSTEM), lt(abandonedAt, cutoff)))
        .returning({ key: operationKey }),
    }));
    this.logger.log(
      `idempotency purge: ${deleted.length} rows, ${rejected.length} rejected keys (< ${cutoff.toISOString()})`,
    );
    return deleted.length;
  }
}
