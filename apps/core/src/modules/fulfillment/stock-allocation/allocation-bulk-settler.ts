import { DbService } from '@app/db';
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
}

export interface FailedKey extends StockKey {
  error: string;
}

export interface SettleAllResult {
  keys: number;
  changedLines: number;
  releasedStrays: number;
  failedKeys: FailedKey[];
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
    const result: SettleAllResult = { keys: keys.length, changedLines: 0, releasedStrays: 0, failedKeys: [] };
    if (!options.apply) return result;

    for (const key of keys) {
      try {
        const settled = await this.dbService.run((trx) => this.settler.settle([key], { kind: 'bulk', runId }, trx));
        result.changedLines += settled.changed.length;
        result.releasedStrays += settled.releasedStrays;
        options.onKey?.(key, settled);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.failedKeys.push({ warehouseId: key.warehouseId, skuId: key.skuId, error: message });
      }
    }
    return result;
  }

  /** 수요 줄이나 떠돌이 예약이 있는 모든 키. 쓰지 않는다 — 맞추는 트랜잭션과 따로 둔다(키 없는 읽기는 `SET LOCAL jit = off` 를 건다). */
  private async readAllKeys(): Promise<StockKey[]> {
    const inputs = await this.dbService.run((trx) => readAllocationInputs(trx));
    return inputs.map(({ warehouseId, skuId }) => ({ warehouseId, skuId }));
  }
}
