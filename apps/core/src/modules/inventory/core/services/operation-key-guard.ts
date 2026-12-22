import { HttpException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { ApplicationException, ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';

/** `abandoned_by` 가 이 값이면 관리자가 버린 것이 아니라 서버가 거절한 키다. */
export const REJECTED_BY_SYSTEM = 'system:rejected';

/** 관리자가 버렸거나 서버가 이미 거절한 요청 키로 온 쓰기 — 반영하지 않았다. */
export class OperationAbandonedError extends ConflictError {
  constructor(abandonedBy: string) {
    super(
      abandonedBy === REJECTED_BY_SYSTEM
        ? '이미 거절된 요청이에요. 필요하면 새로 해 주세요.'
        : '관리자가 버린 작업이에요. 필요하면 새로 해 주세요.',
    );
  }
  getErrorCode(): string {
    return 'OPERATION_ABANDONED';
  }
}

/**
 * 요청 키 하나를 트랜잭션이 끝날 때까지 잡는다. 같은 키로 쓰는 요청과 그 키를 버리는 관리자 정리가 여기서 줄을 선다 —
 * 먼저 끝난 쪽만 이긴다.
 */
export async function lockOperationKey(trx: DbTx, key: string): Promise<void> {
  await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`operation-key:${key}`}, 0))`);
}

/** 키를 잡고, 버렸거나 거절한 키면 반영하지 않고 거절한다. 멱등 기록을 남기는 쓰기 경로의 맨 앞에서 부른다. */
export async function assertOperationKeyUsable(trx: DbTx, key: string): Promise<void> {
  await lockOperationKey(trx, key);
  const [abandoned] = await trx
    .select({ by: wmsTables.abandonedOperationKeys.abandonedBy })
    .from(wmsTables.abandonedOperationKeys)
    .where(eq(wmsTables.abandonedOperationKeys.operationKey, key))
    .limit(1);
  if (abandoned) throw new OperationAbandonedError(abandoned.by);
}

const REMEMBERED_STATUSES = [400, 404, 409, 422];
const RETRYABLE_CODES = ['STOCK_ALLOCATION_BUSY', '40P01'];
const MAX_CAUSE_DEPTH = 5;

function codeOf(error: object): unknown {
  if (error instanceof ApplicationException) return error.getErrorCode();

  const source: unknown = error instanceof HttpException ? error.getResponse() : error;

  return typeof source === 'object' && source !== null && 'code' in source ? source.code : undefined;
}

/** 다시 보내면 되는 실패(잠금 다툼·교착)는 거절로 굳히지 않는다. */
function isFinalRejection(error: unknown): boolean {
  const status =
    error instanceof ApplicationException
      ? error.getHttpStatus()
      : error instanceof HttpException
        ? error.getStatus()
        : undefined;

  if (status === undefined || !REMEMBERED_STATUSES.includes(status)) return false;

  let current: unknown = error;

  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && typeof current === 'object' && current !== null; depth++) {
    const code = codeOf(current);

    if (typeof code === 'string' && RETRYABLE_CODES.includes(code)) return false;

    current = 'cause' in current ? current.cause : undefined;
  }

  return true;
}

export type WorkOutcome<T> = { result: T } | { rejection: unknown };

/**
 * 업무를 savepoint 에서 돌린다. 거절이면 savepoint 만 되돌려 바깥 트랜잭션(키 잠금)을 살려 두고 거절을 값으로 돌려준다 —
 * 부르는 쪽이 `rememberRejection` 으로 적고 커밋한 뒤 던진다. 그 밖의 오류는 그대로 던진다.
 */
export async function attemptWork<T>(trx: DbTx, work: (savepoint: DbTx) => Promise<T>): Promise<WorkOutcome<T>> {
  try {
    return { result: await trx.transaction(work) };
  } catch (error) {
    if (!isFinalRejection(error)) throw error;

    return { rejection: error };
  }
}

/** 거절한 키를 적는다. 다른 작업이 같은 키로 이미 남긴 기록이 있으면 덮지 않는다. 키 잠금을 쥔 채 부른다. */
export async function rememberRejection(trx: DbTx, key: string): Promise<void> {
  const requests = wmsTables.inventoryIdempotencyRequests;
  const commands = wmsTables.fulfillmentCommandRequests;
  const [request] = await trx.select({ id: requests.id }).from(requests).where(eq(requests.key, key)).limit(1);
  const [command] = await trx
    .select({ id: commands.id })
    .from(commands)
    .where(eq(commands.idempotencyKey, key))
    .limit(1);

  if (request || command) return;

  await trx
    .insert(wmsTables.abandonedOperationKeys)
    .values({ operationKey: key, abandonedBy: REJECTED_BY_SYSTEM })
    .onConflictDoNothing();
}
