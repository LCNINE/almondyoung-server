import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { LedgerQuestionRepository, type LedgerQuestionDetailRow } from './read-model/ledger-question.repository';

/** 내 질문 목록에 보이는 개수. */
export const LEDGER_QUESTION_LIST_LIMIT = 20;

export type LedgerQuestionItem = { id: string; question: string; spec: Record<string, unknown>; createdAt: string };
export type LedgerQuestionDetail = LedgerQuestionDetailRow;

/** 남의 것과 없는 것을 같은 말로 답한다 — 어느 쪽인지 알려 주지 않는다. */
const NOT_FOUND = '질문 기록을 찾을 수 없습니다';

/** 내 질문 기록을 다시 읽는다. 언제나 부른 사람의 것만 본다. */
@Injectable()
export class LedgerQuestionReader {
  constructor(private readonly repository: LedgerQuestionRepository) {}

  /** 시험 실행을 통과한(ok) 것만, 새것부터. */
  async list(userId: string | undefined): Promise<LedgerQuestionItem[]> {
    const rows = await this.repository.listOk(this.caller(userId), LEDGER_QUESTION_LIST_LIMIT);
    return rows.map((row) => ({ id: row.id, question: row.question, spec: row.spec, createdAt: row.createdAt.toISOString() }));
  }

  /** 상태와 무관하게 하나. */
  async get(userId: string | undefined, id: string): Promise<LedgerQuestionDetail> {
    const row = await this.repository.findOwned(this.caller(userId), id);
    if (!row) throw new NotFoundError(NOT_FOUND);
    return row;
  }

  private caller(userId: string | undefined): string {
    if (!userId) throw new Error('인증된 요청에 사용자 id 가 없습니다');
    return userId;
  }
}
