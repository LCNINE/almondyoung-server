import type { DbService } from '@app/db';
import type { wmsSchema } from '../../../inventory/schema/inventory.schema';

/**
 * 스펙이 쓰는 멤버만 가진 대역. 멤버 이름은 T 의 것만 받는다.
 * 부분 객체라 T 로 단언한다 — 넣지 않은 멤버를 부르면 그 자리에서 실패한다.
 */
export function doubleOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T;
}

/** 접속 없이 `run` 이 넘겨받은 트랜잭션 대역만 건네는 DbService. */
export const dbDouble = (trx: object) =>
  doubleOf<DbService<typeof wmsSchema>>({ run: (fn: (tx: object) => Promise<unknown>) => fn(trx) });

/** 어떤 순서로 이어 불러도 자신을 돌려주고, 기다리면 `rows` 를 주는 쿼리 대역. */
export function queryDouble(rows: unknown) {
  return Object.assign(Promise.resolve(rows), {
    from: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    for: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    onConflictDoNothing: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
  });
}
