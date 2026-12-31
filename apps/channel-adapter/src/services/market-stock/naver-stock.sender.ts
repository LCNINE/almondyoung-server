import { Injectable, Logger } from '@nestjs/common';
import { isNaverUnavailable } from '../../adapters/naver/clients/naver-base.client';
import type { MarketStockItem } from '../../types';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { sampleOf } from './log-sample';
import type { PlannedSend } from './market-stock.plan';
import { MarketStockRepository } from './market-stock.repository';
import { NaverStockWriter, type StockSend } from './naver-stock.writer';

const CHANNEL = 'naver';
/**
 * 네이버 장애(`isNaverUnavailable`)가 이만큼 연달아 나면 남은 상품을 다음 회차로 미룬다. 지워진 상품처럼 그 상품만의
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

type Failure = { channelItemId: string; reason: string };
type Items = ReadonlyMap<string, MarketStockItem>;

/** `failureCount` 는 이번 실패 앞에 있던 연속 실패 횟수, `unavailable` 은 네이버 장애로 실패했는가다. */
export function retryDelayMs(failureCount: number, unavailable: boolean): number {
  const longest = unavailable ? MAX_OUTAGE_RETRY_MS : MAX_RETRY_MS;
  return Math.min(FIRST_RETRY_MS * 2 ** failureCount, longest) - RETRY_EARLY_MS;
}

/** 정해진 계획을 네이버에 보내고 결과를 남긴다 (#1246, 설계 §5.3·§5.5). 한 상품의 실패는 다른 상품을 막지 않는다. */
@Injectable()
export class NaverStockSender {
  private readonly logger = new Logger(NaverStockSender.name);

  constructor(
    private readonly writer: NaverStockWriter,
    private readonly repository: MarketStockRepository,
  ) {}

  /** 세는 단위는 상품이다. `deferred` 는 기록을 남기지 않으므로 다음 회차가 그대로 다시 정한다. */
  async send(input: {
    plan: readonly PlannedSend[];
    items: Items;
    /** 보낼 수량을 읽기 시작한 때. 그 뒤에 선 «다시 보낼 표시»는 남는다. */
    readAt: Date;
    deadline: Date;
    /** 0 이 아닌 값을 아직 보내도 되는가. 쓰기 직전마다 다시 묻는다. */
    canRaise: () => Promise<boolean>;
  }): Promise<SendResult> {
    const { plan, items, readAt, deadline, canRaise } = input;
    const result: SendResult = { sent: 0, failed: 0, deferred: 0 };
    const { groups, orphans } = groupByParent(plan, items);

    const unsendable: Failure[] = orphans.map(({ channelItemId }) => ({
      channelItemId,
      reason: '원상품번호를 모른다 — 첫 주문이 오면 배운다',
    }));
    await this.recordFailures(items, unsendable);
    result.failed += orphans.length;

    let consecutiveOutages = 0;
    for (const [originProductNo, group] of groups) {
      if (consecutiveOutages >= MAX_CONSECUTIVE_OUTAGES || Date.now() >= deadline.getTime()) {
        result.deferred += group.length;
        continue;
      }

      const prepared = await this.callNaver(originProductNo, group, items, () =>
        this.writer.prepare(originProductNo, group),
      );
      if (!prepared.ok) {
        result.failed += group.length;
        consecutiveOutages = prepared.unavailable ? consecutiveOutages + 1 : 0;
        continue;
      }
      const { write, unsupported } = prepared.value;
      await this.recordFailures(items, unsupported);
      result.failed += unsupported.length;
      unsendable.push(...unsupported);

      const raises = write.sends.some((send) => send.quantity > 0);
      const sends = raises && !(await canRaise()) ? write.sends.filter((send) => send.quantity === 0) : write.sends;
      result.deferred += write.sends.length - sends.length;

      if (sends.length > 0) {
        // 응답을 못 받거나 여기서 죽어도 다음 회차가 다시 보내게 쓰기 전에 표시한다. `markSent` 가 지운다.
        await this.repository.requestResend(
          CHANNEL,
          sends.map((send) => send.channelItemId),
          readAt,
        );
        const written = await this.callNaver(originProductNo, sends, items, () =>
          this.writer.write({ ...write, sends }),
        );
        if (!written.ok) {
          result.failed += sends.length;
          consecutiveOutages = written.unavailable ? consecutiveOutages + 1 : 0;
          continue;
        }
        await this.repository.markSent(CHANNEL, sends, { readAt, sentAt: new Date() });
        result.sent += sends.length;
      }
      consecutiveOutages = 0;
    }

    if (unsendable.length > 0) {
      const samples = sampleOf(unsendable.map(({ channelItemId, reason }) => `${channelItemId}(${reason})`));
      this.logger.warn(`[${CHANNEL}] 재고를 보낼 수 없는 상품 ${samples}`);
    }
    return result;
  }

  /** 네이버 호출이 던지면 그 상품들을 실패로 남긴다. DB 오류는 삼키지 않는다. */
  private async callNaver<T>(
    originProductNo: string,
    sends: readonly StockSend[],
    items: Items,
    call: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; unavailable: boolean }> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const reason = errorMessage(error);
      const unavailable = isNaverUnavailable(error);
      this.logger.warn(`[${CHANNEL}] 재고를 보내지 못했다 — 원상품 ${originProductNo}: ${reason}`);
      await this.recordFailures(
        items,
        sends.map(({ channelItemId }) => ({ channelItemId, reason })),
        unavailable,
      );
      return { ok: false, unavailable };
    }
  }

  private async recordFailures(items: Items, failures: readonly Failure[], unavailable = false): Promise<void> {
    if (failures.length === 0) return;
    const now = Date.now();
    await this.repository.markFailed(
      CHANNEL,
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

/** 네이버는 원상품 단위로 받는다. 묶음의 순서는 계획에서 첫 줄이 놓인 자리다. */
function groupByParent(plan: readonly PlannedSend[], items: Items) {
  const groups = new Map<string, StockSend[]>();
  const orphans: StockSend[] = [];
  for (const { channelItemId, quantity } of plan) {
    const parent = items.get(channelItemId)?.parentProductId;
    if (!parent) {
      orphans.push({ channelItemId, quantity });
      continue;
    }
    const group = groups.get(parent) ?? [];
    group.push({ channelItemId, quantity });
    groups.set(parent, group);
  }
  return { groups, orphans };
}
