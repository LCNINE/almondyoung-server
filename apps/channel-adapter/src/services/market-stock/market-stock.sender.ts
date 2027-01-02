import { Injectable, Logger } from '@nestjs/common';
import type { MarketStockItem } from '../../types';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { sampleOf } from './log-sample';
import type { MarketChannel } from './market-channels';
import type { PlannedSend } from './market-stock.plan';
import { MarketStockRepository } from './market-stock.repository';
import type { MarketStockWriter, StockFailureKind, StockSend, Unsendable } from './market-stock.writer';

/**
 * 채널 장애(`unavailable`)가 이만큼 연달아 나면 남은 상품을 다음 회차로 미룬다. 지워진 상품처럼 그 상품만의
 * 실패는 세지 않는다 — 한 번도 못 보낸 상품이 앞에 서므로, 세면 그런 상품 셋이 뒤의 품절까지 막는다.
 */
const MAX_CONSECUTIVE_OUTAGES = 3;
const FIRST_RETRY_MS = 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;
/** 장애는 언제 풀릴지 모른다 — 길게 기다리면 풀린 뒤에도 품절이 밀린다. */
const MAX_OUTAGE_RETRY_MS = 5 * 60 * 1000;
/** 크론은 매분 돈다. 딱 1분을 기다리면 다음 회차를 몇 초 차이로 놓쳐 두 회차 뒤에 나간다. */
const RETRY_EARLY_MS = 10 * 1000;

export type SendResult = { sent: number; failed: number; deferred: number };

type Items = ReadonlyMap<string, MarketStockItem>;

/** `failureCount` 는 이번 실패 앞에 있던 연속 실패 횟수, `unavailable` 은 채널 장애로 실패했는가다. */
export function retryDelayMs(failureCount: number, unavailable: boolean): number {
  const longest = unavailable ? MAX_OUTAGE_RETRY_MS : MAX_RETRY_MS;
  return Math.min(FIRST_RETRY_MS * 2 ** failureCount, longest) - RETRY_EARLY_MS;
}

async function rest(ms: number): Promise<void> {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 정해진 계획을 마켓에 보내고 결과를 남긴다 (#1246, 설계 §5.3·§5.5). 한 상품의 실패는 다른 상품을 막지 않는다. */
@Injectable()
export class MarketStockSender {
  private readonly logger = new Logger(MarketStockSender.name);

  constructor(private readonly repository: MarketStockRepository) {}

  /** 세는 단위는 상품이다. `deferred` 는 기록을 남기지 않으므로 다음 회차가 그대로 다시 정한다. */
  async send(input: {
    writer: MarketStockWriter;
    plan: readonly PlannedSend[];
    items: Items;
    /** 보낼 수량을 읽기 시작한 때. 그 뒤에 선 «다시 보낼 표시»는 남는다. */
    readAt: Date;
    deadline: Date;
    /** 0 이 아닌 값을 아직 보내도 되는가. 쓰기 직전마다 다시 묻는다. */
    canRaise: () => Promise<boolean>;
  }): Promise<SendResult> {
    const { writer, plan, items, readAt, deadline, canRaise } = input;
    const { channel } = writer;
    const result: SendResult = { sent: 0, failed: 0, deferred: 0 };
    const { batches, unsendable } = writer.batches(plan, items);
    await this.recordFailures(channel, items, unsendable);
    result.failed += unsendable.length;

    let consecutiveOutages = 0;
    let paused = false;
    let restBeforeNext = false;
    const fail = (kind: StockFailureKind, count: number) => {
      // 부르지 않은 상품은 실패가 아니다 — 기록 없이 다음 회차가 다시 정한다.
      if (kind === 'paused') {
        paused = true;
        result.deferred += count;
        return;
      }
      result.failed += count;
      consecutiveOutages = kind === 'unavailable' ? consecutiveOutages + 1 : 0;
      restBeforeNext = kind === 'rejected';
    };
    for (const { key, sends: batch } of batches) {
      const stopped = paused || consecutiveOutages >= MAX_CONSECUTIVE_OUTAGES;
      if (!stopped && restBeforeNext) {
        restBeforeNext = false;
        await rest(writer.restAfterRejectionMs);
      }
      if (stopped || Date.now() >= deadline.getTime()) {
        result.deferred += batch.length;
        continue;
      }

      const prepared = await this.callChannel(writer, key, batch, items, () => writer.prepare(key, batch));
      if (!prepared.ok) {
        fail(prepared.kind, batch.length);
        continue;
      }
      const { write, unsupported } = prepared.value;
      await this.recordFailures(channel, items, unsupported);
      result.failed += unsupported.length;
      unsendable.push(...unsupported);

      const raises = write.sends.some((send) => send.quantity > 0);
      const sends = raises && !(await canRaise()) ? write.sends.filter((send) => send.quantity === 0) : write.sends;
      result.deferred += write.sends.length - sends.length;

      if (sends.length > 0) {
        // 응답을 못 받거나 여기서 죽어도 다음 회차가 다시 보내게 쓰기 전에 표시한다. `markSent` 가 지운다.
        await this.repository.requestResend(
          channel,
          sends.map((send) => send.channelItemId),
          readAt,
        );
        const written = await this.callChannel(writer, key, sends, items, () => writer.write({ ...write, sends }));
        if (!written.ok) {
          fail(written.kind, sends.length);
          continue;
        }
        await this.repository.markSent(channel, sends, { readAt, sentAt: new Date() });
        result.sent += sends.length;
      }
      consecutiveOutages = 0;
    }

    if (unsendable.length > 0) {
      const samples = sampleOf(unsendable.map(({ channelItemId, reason }) => `${channelItemId}(${reason})`));
      this.logger.warn(`[${channel}] 재고를 보낼 수 없는 상품 ${samples}`);
    }
    return result;
  }

  /** 마켓 호출이 던지면 그 상품들을 실패로 남긴다(`paused` 는 남기지 않는다). DB 오류는 삼키지 않는다. */
  private async callChannel<T>(
    writer: MarketStockWriter,
    key: string,
    sends: readonly StockSend[],
    items: Items,
    call: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; kind: StockFailureKind }> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const reason = errorMessage(error);
      const kind = writer.failureKind(error);
      if (kind === 'paused') {
        this.logger.warn(`[${writer.channel}] 채널이 멈춰 남은 상품을 다음 회차로 미룬다 — ${key}: ${reason}`);
        return { ok: false, kind };
      }
      this.logger.warn(`[${writer.channel}] 재고를 보내지 못했다 — ${key}: ${reason}`);
      await this.recordFailures(
        writer.channel,
        items,
        sends.map(({ channelItemId }) => ({ channelItemId, reason })),
        kind === 'unavailable',
      );
      return { ok: false, kind };
    }
  }

  private async recordFailures(
    channel: MarketChannel,
    items: Items,
    failures: readonly Unsendable[],
    unavailable = false,
  ): Promise<void> {
    if (failures.length === 0) return;
    const now = Date.now();
    await this.repository.markFailed(
      channel,
      failures.map(({ channelItemId, reason }) => {
        const before = items.get(channelItemId)?.failureCount ?? 0;
        return {
          channelItemId,
          error: reason,
          failureCount: before + 1,
          nextAttemptAt: new Date(now + retryDelayMs(before, unavailable)),
        };
      }),
    );
  }
}
