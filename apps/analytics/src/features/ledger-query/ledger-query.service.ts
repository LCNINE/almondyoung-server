import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { parseLedgerSpec } from './domain/ledger-spec';
import type { LedgerZoom } from './domain/ledger-sql';
import { ledgerScreenExamples, type LEDGER_EXAMPLES } from './domain/ledger-examples';
import { ledgerGrammar, type LedgerGrammar } from './domain/ledger-grammar';
import { LedgerQuestionManager, type LedgerQuestionOutcome, type LedgerRecordInput } from './ledger-question.manager';
import { LedgerQuestionReader, type LedgerQuestionDetail, type LedgerQuestionItem } from './ledger-question.reader';
import { LedgerQueryRunner, type LedgerCell, type LedgerMatched, type LedgerResult, type Scalar } from './read-model/ledger-query.runner';

export type LedgerRunInput = { spec: unknown; zoom?: LedgerZoom; bin?: unknown };
export type LedgerListInput = { spec: unknown; bin?: unknown };
export type LedgerCellInput = { key: string; period: string; zoom: LedgerZoom };

/** 'YYYY-MM-DD' 이고 달력에 있는 날인가. */
function isRealDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function binOf(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.length <= 200) return value;
  throw new BadRequestError('bin 은 묶음 번호(정수)나 묶음 이름(글자)이어야 합니다');
}

/** 고객 장부 질의. 명세를 검증해 실행기에 넘긴다 — 줄 원본은 밖에서 정할 수 없다. */
@Injectable()
export class LedgerQueryService {
  constructor(
    private readonly runner: LedgerQueryRunner,
    private readonly questions: LedgerQuestionManager,
    private readonly questionReader: LedgerQuestionReader,
  ) {}

  /** AI 가 쓴 답을 시험 실행해 판정하고 질문 기록에 적는다. */
  async record(input: LedgerRecordInput): Promise<LedgerQuestionOutcome> {
    return this.questions.record(input);
  }

  /** 내 질문 기록 중 통과한 것, 새것부터. */
  async myQuestions(input: { userId?: string }): Promise<LedgerQuestionItem[]> {
    return this.questionReader.list(input.userId);
  }

  /** 내 질문 기록 하나. 남의 것·없는 것은 NotFoundError. */
  async myQuestion(input: { userId?: string; id: string }): Promise<LedgerQuestionDetail> {
    return this.questionReader.get(input.userId, input.id);
  }

  async run(input: LedgerRunInput): Promise<LedgerResult> {
    return this.runner.run(parseLedgerSpec(input.spec), { zoom: input.zoom ?? 'm', bin: binOf(input.bin) });
  }

  examples(): typeof LEDGER_EXAMPLES {
    return ledgerScreenExamples();
  }

  grammar(): LedgerGrammar {
    return ledgerGrammar();
  }

  async matched(input: { spec: unknown }): Promise<LedgerMatched> {
    return this.runner.matched(parseLedgerSpec(input.spec), {});
  }

  async cell(input: LedgerCellInput): Promise<LedgerCell> {
    if (typeof input.key !== 'string' || input.key.length === 0 || input.key.length > 255) throw new BadRequestError('고객 키가 없습니다');
    if (typeof input.period !== 'string' || !isRealDate(input.period)) throw new BadRequestError('기간은 YYYY-MM-DD 날짜여야 합니다');
    return this.runner.cell({ key: input.key, period: input.period, zoom: input.zoom });
  }

  async list(input: LedgerListInput): Promise<{ columns: string[]; rows: Scalar[][] }> {
    return this.runner.list(parseLedgerSpec(input.spec), { bin: binOf(input.bin) });
  }
}
