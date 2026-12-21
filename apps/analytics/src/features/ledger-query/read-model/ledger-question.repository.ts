import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { analyticsSchema, ledgerQueries } from '../../../schema';

/** 글로 물은 질문 하나의 결과. ok: 명세가 시험 실행을 통과했다 / invalid: 명세가 틀렸거나 읽지 못했다 / cannot: 모델이 장부로 답할 수 없다고 했다. */
export type LedgerQuestionStatus = 'ok' | 'invalid' | 'cannot';

export type LedgerQuestionRow = {
  userId: string;
  question: string;
  status: LedgerQuestionStatus;
  spec: Record<string, unknown> | null;
  detail: string | null;
  model: string | null;
  retryOf: string | null;
};

/** 목록 한 줄 — 시험 실행을 통과한(ok) 기록뿐이라 명세가 언제나 있다. */
export type LedgerQuestionListRow = { id: string; question: string; spec: Record<string, unknown>; createdAt: Date };

/** 기록 하나 — 상태와 무관하다. */
export type LedgerQuestionDetailRow = {
  id: string;
  question: string;
  status: LedgerQuestionStatus;
  spec: Record<string, unknown> | null;
  detail: string | null;
};

/** status 칸은 varchar 라 글자로 온다. Manager 만 적으므로 셋 밖의 값이면 고장이다. */
function statusOf(value: string): LedgerQuestionStatus {
  if (value === 'ok' || value === 'invalid' || value === 'cannot') return value;
  throw new Error(`질문 기록의 상태를 모릅니다: ${value}`);
}

/** jsonb 칸은 unknown 으로 온다. 적을 때 객체만 받으므로(경로의 DTO·Manager) 객체가 아니면 고장이다. */
function specOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('질문 기록의 명세가 객체가 아닙니다');
  // 위에서 null·배열이 아닌 객체임을 확인했다 — jsonb 의 unknown 을 객체로 좁히는 자리다.
  return value as Record<string, unknown>;
}

/**
 * 질문 기록(`ledger_queries`). 앱의 DB 접속으로 쓴다 — 질의 실행기의 전용 읽기 계정과는 따로다.
 */
@Injectable()
export class LedgerQuestionRepository {
  constructor(@InjectTypedDb<typeof analyticsSchema>() private readonly database: DbService<typeof analyticsSchema>) {}

  /** 한 줄 적고 새 id 를 돌려준다. */
  async insert(row: LedgerQuestionRow): Promise<string> {
    const [created] = await this.database.db.insert(ledgerQueries).values(row).returning({ id: ledgerQueries.id });
    if (!created) throw new Error('질문 기록을 적었는데 id 가 돌아오지 않았습니다');
    return created.id;
  }

  /** 그 사람의 ok 기록을 새것부터 limit 개. */
  async listOk(userId: string, limit: number): Promise<LedgerQuestionListRow[]> {
    const rows = await this.database.db
      .select({ id: ledgerQueries.id, question: ledgerQueries.question, spec: ledgerQueries.spec, createdAt: ledgerQueries.createdAt })
      .from(ledgerQueries)
      .where(and(eq(ledgerQueries.userId, userId), eq(ledgerQueries.status, 'ok'), isNotNull(ledgerQueries.spec)))
      .orderBy(desc(ledgerQueries.createdAt))
      .limit(limit);
    return rows.map((row) => ({ ...row, spec: specOf(row.spec) }));
  }

  /** 그 사람의 기록 하나. 남의 것이면 없는 것과 같이 null 이다. */
  async findOwned(userId: string, id: string): Promise<LedgerQuestionDetailRow | null> {
    const [row] = await this.database.db
      .select({
        id: ledgerQueries.id,
        question: ledgerQueries.question,
        status: ledgerQueries.status,
        spec: ledgerQueries.spec,
        detail: ledgerQueries.detail,
      })
      .from(ledgerQueries)
      .where(and(eq(ledgerQueries.id, id), eq(ledgerQueries.userId, userId)))
      .limit(1);
    if (!row) return null;
    return { ...row, status: statusOf(row.status), spec: row.spec === null ? null : specOf(row.spec) };
  }

  /** 영구 삭제된 계정의 기록을 모두 지운다. */
  async deleteByUser(userId: string): Promise<void> {
    await this.database.db.delete(ledgerQueries).where(eq(ledgerQueries.userId, userId));
  }
}
