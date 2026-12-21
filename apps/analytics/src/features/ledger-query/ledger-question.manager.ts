import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { parseLedgerSpec } from './domain/ledger-spec';
import { LedgerQueryRunner } from './read-model/ledger-query.runner';
import { LedgerQuestionRepository, type LedgerQuestionRow, type LedgerQuestionStatus } from './read-model/ledger-question.repository';

export type LedgerRecordInput = {
  /** 부른 사람. 가드를 지난 요청이면 언제나 있다. */
  userId?: string;
  question: string;
  /** 모델이 낸 명세. */
  spec?: Record<string, unknown>;
  /** 모델이 장부로 담을 수 없다고 한 이유. */
  cannot?: string;
  model?: string;
  retryOf?: string;
};

export type LedgerQuestionOutcome = { id: string; status: LedgerQuestionStatus; detail?: string };

const DETAIL_LIMIT = 500;
const UNREADABLE = '답을 명세로 읽지 못했습니다';
/**
 * 명세 JSON 의 글자 수 상한. 넘으면 검사도 시험 실행도 하지 않고 명세 없이 `invalid` 로 적는다 —
 * 다시 묻기는 틀린 시도의 명세를 지시문에 그대로 붙이므로, 이 상한이 그 크기도 묶는다.
 */
export const LEDGER_SPEC_CHAR_LIMIT = 20_000;
const TOO_LONG = '명세가 너무 깁니다';

/**
 * 모델이 쓴 답을 판정해 적는다.
 * 명세는 시험으로 돌려 본다(runner.check) — 틀린 명세(400)만 `invalid` 로 적고, 바쁨(429)·꺼짐(503)·고장(500)은
 * 명세 탓이 아니므로 적지 않고 그대로 던진다.
 */
@Injectable()
export class LedgerQuestionManager {
  constructor(
    private readonly runner: LedgerQueryRunner,
    private readonly repository: LedgerQuestionRepository,
  ) {}

  async record(input: LedgerRecordInput): Promise<LedgerQuestionOutcome> {
    if (!input.userId) throw new Error('인증된 요청에 사용자 id 가 없습니다');
    if (input.spec !== undefined && input.cannot !== undefined) throw new BadRequestError('명세와 못 담는 이유를 함께 보낼 수 없습니다');
    const base = { userId: input.userId, question: input.question, model: input.model ?? null, retryOf: input.retryOf ?? null };

    if (input.cannot !== undefined) return this.write({ ...base, status: 'cannot', spec: null, detail: input.cannot });
    if (input.spec === undefined) return this.write({ ...base, status: 'invalid', spec: null, detail: UNREADABLE });
    if (JSON.stringify(input.spec).length > LEDGER_SPEC_CHAR_LIMIT) {
      return this.write({ ...base, status: 'invalid', spec: null, detail: TOO_LONG });
    }

    try {
      await this.runner.check(parseLedgerSpec(input.spec));
    } catch (error) {
      if (!(error instanceof BadRequestError)) throw error;
      return this.write({ ...base, status: 'invalid', spec: input.spec, detail: error.message });
    }
    return this.write({ ...base, status: 'ok', spec: input.spec, detail: null });
  }

  private async write(row: LedgerQuestionRow): Promise<LedgerQuestionOutcome> {
    const detail = row.detail === null ? null : row.detail.slice(0, DETAIL_LIMIT);
    const id = await this.repository.insert({ ...row, detail });
    return detail === null ? { id, status: row.status } : { id, status: row.status, detail };
  }
}
