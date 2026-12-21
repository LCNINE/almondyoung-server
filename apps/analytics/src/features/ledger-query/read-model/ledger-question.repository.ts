import { Injectable } from '@nestjs/common';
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
}
