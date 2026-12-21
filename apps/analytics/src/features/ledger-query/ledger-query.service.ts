import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { parseLedgerSpec } from './domain/ledger-spec';
import type { LedgerZoom } from './domain/ledger-sql';
import { LEDGER_EXAMPLES } from './domain/ledger-examples';
import { ledgerGrammar, type LedgerGrammar } from './domain/ledger-grammar';
import { LedgerQuestionManager, type LedgerQuestionOutcome, type LedgerRecordInput } from './ledger-question.manager';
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
  ) {}

  /** AI 가 쓴 답을 시험 실행해 판정하고 질문 기록에 적는다. */
  async record(input: LedgerRecordInput): Promise<LedgerQuestionOutcome> {
    return this.questions.record(input);
  }

  async run(input: LedgerRunInput): Promise<LedgerResult> {
    return this.runner.run(parseLedgerSpec(input.spec), { zoom: input.zoom ?? 'm', bin: binOf(input.bin) });
  }

  examples(): typeof LEDGER_EXAMPLES {
    return LEDGER_EXAMPLES;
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
