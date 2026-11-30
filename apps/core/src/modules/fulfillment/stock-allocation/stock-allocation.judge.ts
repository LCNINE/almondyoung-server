import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { DbTx, wmsSchema } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { AllocationDrift, diffAllocation, DriftSummary, summarizeDrift } from './allocation-diff';
import { readAllocationInputs, readCurrentAllocation, StockKey } from './allocation-inputs.reader';

/**
 * 재고 배정 판정자 — 저장된 배정(수요 줄의 확정 예약)이 `allocate` 결과와 다른 줄을 센다 (설계 §9).
 *
 * **고치지 않는다.** 판정자가 고치기까지 하면 초록불이 «원래 옳았다»가 아니라 «방금 내가 고쳤다»가 되어 신호가 사라진다.
 * 전환 전에는 «지금 예약이 함수 결과와 얼마나 다른가»를 재는 도구이고, 전환 뒤에는 다시 계산을 빼먹은 길을 찾는 도구다.
 */
@Injectable()
export class StockAllocationJudge {
  private readonly logger = new Logger(StockAllocationJudge.name);

  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * 지금 맥락의 DB 하나를 잰다. 읽기 전용 스냅샷 트랜잭션 하나에서 입력과 지금 배정을 함께 읽는다 —
   * 따로 읽으면 그 사이에 돈 예약 변경이 가짜 차이로 잡힌다.
   */
  async judge(): Promise<DriftSummary> {
    return this.dbService.db.transaction((trx) => this.judgeIn(trx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  /** 주어진 트랜잭션에서 잰다. `keys` 를 주면 그 (창고, SKU)만 잰다. */
  async judgeIn(trx: DbTx, keys?: readonly StockKey[]): Promise<DriftSummary> {
    const inputs = await readAllocationInputs(trx, keys);
    const current = await readCurrentAllocation(trx, keys);
    const drifts: AllocationDrift[] = inputs.flatMap((input) => diffAllocation(input, current));
    const strayReservations = inputs.reduce((sum, input) => sum + input.strays.length, 0);
    return summarizeDrift(inputs.length, drifts, strayReservations);
  }

  /**
   * 야간 대사들(03:00 원장 → 03:05 좀비 예약 → 03:10 출고) 뒤에 잰다.
   * 크론 러너가 테넌트 DB 마다 그 맥락에서 이 본문을 부르고, 본문이 던지면 그 DB 의 실패로 남긴 뒤 다음 DB 로 간다 — 여기서 삼키지 않는다.
   * 던진 DB 는 게이지를 건드리지 않는다 — 잰 시각이 멈춘 것으로 실패가 보인다. 판단의 정본은 로그 한 줄(요약 전체)이다.
   */
  @CronOnce('15 3 * * *', { name: 'stock-allocation-judge', timeZone: 'Asia/Seoul' })
  async scheduledJudge(): Promise<void> {
    const summary = await this.judge();
    // 프로세스 안에 값을 쌓아 더하지 않는다 — 주기마다 다른 태스크가 선점하므로 낡은 값이 섞인다.
    // DB 키를 꼬리표로 쓰고 잰 시각을 함께 낸다. 읽는 쪽은 꼬리표마다 «잰 시각이 가장 늦은» 값을 본다.
    this.metrics.setStockAllocationDrift(
      this.dbService.currentDatabaseKey() ?? 'default',
      summary.driftedLines,
      new Date(),
    );

    if (summary.driftedLines === 0 && summary.strayReservations === 0) {
      this.logger.log(`재고 배정 판정: 다른 줄 없음 (키 ${summary.checkedKeys}개)`);
    } else if (summary.driftedLines === 0) {
      this.logger.warn(`재고 배정 판정: 살아 있지 않은 상자에 남은 예약이 있다 ${JSON.stringify(summary)}`);
    } else {
      this.logger.warn(`재고 배정 판정: 저장된 배정이 함수 결과와 다르다 ${JSON.stringify(summary)}`);
    }
  }
}
