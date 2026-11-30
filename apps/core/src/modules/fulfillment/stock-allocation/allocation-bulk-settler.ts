import { DbService } from '@app/db';
import { HttpException } from '@nestjs/common';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { readAllocationInputs, StockKey } from './allocation-inputs.reader';
import { SettleResult, StockAllocationSettler } from './allocation-settler';

export interface SettleAllOptions {
  /** false 면 키 목록만 읽고 한 행도 쓰지 않는다 */
  apply: boolean;
  /** 키 하나를 맞출 때마다(성공한 키만) 불린다 — 진행 표시용 */
  onKey?: (key: StockKey, result: SettleResult) => void;
  /** 주면 그 키만, 안 주면 DB 전체(수요 줄이나 떠돌이 예약이 있는 모든 키). 통합 스펙이 제 세계의 키만 넘기는 데도 쓴다 */
  keys?: readonly StockKey[];
  /** 연달아 이만큼 실패하면 멈춘다(기본 20) — 터널·DB 가 끊기면 남은 키가 전부 접속 타임아웃을 기다리며 실패한다. 성공 한 번이면 세기가 0 으로 돌아간다 */
  maxConsecutiveFailures?: number;
}

export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 20;

/** 실패한 키 하나. `error` 는 짧은 꼬리표다 — 메시지 원문은 접속 실패의 호스트·쿼리를 들고 있을 수 있어 담지 않는다. */
export interface FailedKey extends StockKey {
  error: string;
}

/**
 * 오류의 짧은 꼬리표 — `STOCK_ALLOCATION_BUSY`, 교착은 `DEADLOCK_40P01`, HttpException 이면 응답의 `code`
 * (예: 불변식이 깨진 상자가 막은 `FULFILLMENT_INVARIANT_VIOLATION`), 그 밖에는 `code`(드라이버 SQLSTATE·`ECONNREFUSED`)나 클래스 이름.
 * drizzle 이 드라이버 오류를 `cause` 로 감싸므로 사슬을 몇 단계 따라간다.
 */
export function failureTagOf(error: unknown): string {
  let current: unknown = error;
  let firstCode: string | undefined;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    if (current instanceof HttpException) {
      const response = current.getResponse();
      if (typeof response === 'object' && response !== null && 'code' in response && typeof response.code === 'string')
        return response.code;
    }
    if ('getErrorCode' in current && typeof current.getErrorCode === 'function') {
      const code: unknown = current.getErrorCode();
      if (code === 'STOCK_ALLOCATION_BUSY') return code;
    }
    const code = 'code' in current && typeof current.code === 'string' ? current.code : undefined;
    if (code === '40P01') return 'DEADLOCK_40P01';
    firstCode ??= code;
    current = 'cause' in current ? current.cause : undefined;
  }
  if (firstCode) return firstCode;
  return error instanceof Error ? error.name : typeof error;
}

export interface SettleAllResult {
  keys: number;
  changedLines: number;
  releasedStrays: number;
  failedKeys: FailedKey[];
  /** 연속 실패로 멈췄다 */
  aborted: boolean;
  /** 멈춰서 시도하지 않은 키 수 */
  notAttempted: number;
}

/**
 * 테넌트 DB 하나를 통째로 맞춘다 — 배포 뒤 사람이 한 번 돌리는 운영 명령의 몸통(`scripts/ops/settle-stock-allocation.ts`).
 *
 * **키마다 트랜잭션 하나.** 잠금 절차가 실패하면 409 `STOCK_ALLOCATION_BUSY` 이고(교착 40P01 은 드라이버 오류로 올라올 수도 있다),
 * savepoint 앞에서 잡은 잠금이 그대로라 같은 트랜잭션을 계속 쓰면 안 된다. 키마다 따로 열면 한 키의 실패가 다른 키를
 * 되돌리지 않고, 잠금도 키 하나 몫만 쥔다. 실패한 키는 멈추지 않고 모아 끝에 낸다 — 다시 돌리면 그 키만 남는다(멱등).
 *
 * 예약 행은 쓰지 않는다 — 쓰는 것은 `StockAllocationSettler` 뿐이다. 요청 밖이므로 부르는 쪽이 DB 맥락을 세운다.
 */
export class StockAllocationBulkSettler {
  constructor(
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly settler: StockAllocationSettler,
  ) {}

  async settleAll(runId: string, options: SettleAllOptions): Promise<SettleAllResult> {
    const keys = options.keys ?? (await this.readAllKeys());
    const result: SettleAllResult = {
      keys: keys.length,
      changedLines: 0,
      releasedStrays: 0,
      failedKeys: [],
      aborted: false,
      notAttempted: 0,
    };
    if (!options.apply) return result;

    const maxConsecutive = options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
    let consecutive = 0;
    for (const [index, key] of keys.entries()) {
      let settled: SettleResult;
      try {
        settled = await this.dbService.run((trx) => this.settler.settle([key], { kind: 'bulk', runId }, trx));
      } catch (error) {
        result.failedKeys.push({ warehouseId: key.warehouseId, skuId: key.skuId, error: failureTagOf(error) });
        consecutive++;
        if (consecutive >= maxConsecutive) {
          result.aborted = true;
          result.notAttempted = keys.length - index - 1;
          break;
        }
        continue;
      }
      consecutive = 0;
      result.changedLines += settled.changed.length;
      result.releasedStrays += settled.releasedStrays;
      // 키는 이미 커밋됐다 — 콜백이 던져도 그 키를 실패로 적지 않는다
      options.onKey?.(key, settled);
    }
    return result;
  }

  /** 수요 줄이나 떠돌이 예약이 있는 모든 키. 쓰지 않는다 — 맞추는 트랜잭션과 따로 둔다(키 없는 읽기는 `SET LOCAL jit = off` 를 건다). */
  private async readAllKeys(): Promise<StockKey[]> {
    const inputs = await this.dbService.run((trx) => readAllocationInputs(trx));
    return inputs.map(({ warehouseId, skuId }) => ({ warehouseId, skuId }));
  }
}
