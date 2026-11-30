import { DbTx } from '../../inventory/schema/inventory.schema';
import {
  SETTLE_LOCK_ATTEMPTS,
  StockAllocationBusyError,
  WidenLocks,
  withAllocationLocks,
} from './allocation-locks';

/**
 * 가짜 tx — `transaction(fn)` 이 `plan` 의 차례대로 오류를 던지거나 `fn(savepoint)` 를 돌린다(끝 걸음이 되풀이된다).
 * 씨앗이 비어 묶음 잠금은 DB 를 건드리지 않고, (SKU, 창고) 잠금이 부르는 `execute` 는 아무것도 하지 않는다.
 */
function fakeTx(plan: Array<unknown>) {
  let calls = 0;
  const savepoint = { execute: jest.fn().mockResolvedValue([]) };
  const transaction = jest.fn(async (fn: (sp: unknown) => Promise<unknown>) => {
    const step = plan[Math.min(calls, plan.length - 1)];
    calls += 1;
    if (step === 'run') return fn(savepoint);
    throw step;
  });
  return { tx: { transaction } as unknown as DbTx, transaction };
}

const deadlock = () => ({ code: '40P01' });
const noEstimate = () => Promise.resolve([] as string[]);

describe('withAllocationLocks — 교착은 다시 하지 않는다', () => {
  it("savepoint 안 교착이면 곧바로 busyReason 'deadlock'", async () => {
    // 두 번째 'run' 단계는 지우지 않는다 — 다시 시도가 되살아나면 body 가 불려 이 테스트가 빨개진다
    const { tx, transaction } = fakeTx([deadlock(), 'run']);
    const body = jest.fn();
    const failure = await withAllocationLocks(tx, [], noEstimate, body).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StockAllocationBusyError);
    expect(failure).toMatchObject({ busyReason: 'deadlock' });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(body).not.toHaveBeenCalled();
  });

  it('cause 로 감싼 40P01 도 같다', async () => {
    const { tx, transaction } = fakeTx([{ cause: deadlock() }, 'run']);
    await expect(withAllocationLocks(tx, [], noEstimate, jest.fn())).rejects.toMatchObject({ busyReason: 'deadlock' });
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it("넓히기 상한을 넘기면 busyReason 'lock-attempts'", async () => {
    const { tx, transaction } = fakeTx([new WidenLocks([])]);
    await expect(withAllocationLocks(tx, [], noEstimate, jest.fn())).rejects.toMatchObject({
      busyReason: 'lock-attempts',
    });
    expect(transaction).toHaveBeenCalledTimes(SETTLE_LOCK_ATTEMPTS);
  });

  it('다른 드라이버 오류(23505)는 그대로 던진다', async () => {
    const original = { code: '23505' };
    const { tx, transaction } = fakeTx([original]);
    await expect(withAllocationLocks(tx, [], noEstimate, jest.fn())).rejects.toBe(original);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
