import { DbService, InjectDb } from '@app/db';
import { Injectable } from '@nestjs/common';
import { userServiceSchema, type UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { and, eq, gte, isNull, lt, lte, or, sql } from 'drizzle-orm';

/** 연속으로 이만큼 틀리면 잠근다. */
export const LOGIN_MAX_FAILURES = 5;
/** 잠그는 시간(분). */
export const LOGIN_LOCK_MINUTES = 5;

const { loginAttempts } = userServiceSchema;

/**
 * 계정마다 로그인 시도를 센다. 비밀번호를 비교하기 «전에» 한 번을 쓰고(`begin`), 맞히면 지운다(`succeeded`).
 * 읽은 값으로 판단하지 않고 조건부 쓰기 한 문장으로 쓰므로, 동시에 여러 번 보내도 한도를 넘겨 비교하지 못한다.
 */
@Injectable()
export class LoginAttemptLimiter {
  constructor(@InjectDb() private readonly dbService: DbService<UserServiceSchema>) {}

  /** 시도 한 번을 쓴다. 잠겨 있거나 한도를 다 썼으면 false — 비밀번호를 비교하지 않는다. */
  async begin(userId: string): Promise<boolean> {
    const now = new Date();
    const [used] = await this.dbService.db
      .insert(loginAttempts)
      .values({ userId, failedCount: 1, updatedAt: now })
      .onConflictDoUpdate({
        target: loginAttempts.userId,
        set: { failedCount: sql`${loginAttempts.failedCount} + 1`, updatedAt: now },
        setWhere: and(
          or(isNull(loginAttempts.lockedUntil), lte(loginAttempts.lockedUntil, now)),
          lt(loginAttempts.failedCount, LOGIN_MAX_FAILURES),
        ),
      })
      .returning({ failedCount: loginAttempts.failedCount });

    if (used) return true;

    // 한도를 다 쓴 채 잠금이 안 걸린 행(틀린 직후 잠그기 전에 끊긴 요청)이 영영 막히지 않게 여기서도 잠근다.
    await this.lockIfExhausted(userId);
    return false;
  }

  /** 틀렸다. 한도를 다 썼으면 잠그고 횟수를 처음으로 돌린다. */
  async failed(userId: string): Promise<void> {
    await this.lockIfExhausted(userId);
  }

  /** 맞혔거나 비밀번호를 새로 정했다 — 횟수와 잠금을 지운다. */
  async clear(userId: string, tx?: Pick<DbService<UserServiceSchema>['db'], 'delete'>): Promise<void> {
    await (tx ?? this.dbService.db).delete(loginAttempts).where(eq(loginAttempts.userId, userId));
  }

  private async lockIfExhausted(userId: string): Promise<void> {
    const now = new Date();
    await this.dbService.db
      .update(loginAttempts)
      .set({ failedCount: 0, lockedUntil: new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60_000), updatedAt: now })
      .where(and(eq(loginAttempts.userId, userId), gte(loginAttempts.failedCount, LOGIN_MAX_FAILURES)));
  }
}
