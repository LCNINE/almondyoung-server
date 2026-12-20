import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { parseLedgerSpec } from './domain/ledger-spec';
import type { LedgerZoom } from './domain/ledger-sql';
import { LedgerQueryRunner, type LedgerResult, type Scalar } from './read-model/ledger-query.runner';

export type LedgerRunInput = { spec: unknown; zoom?: LedgerZoom; bin?: unknown };
export type LedgerListInput = { spec: unknown; bin?: unknown };

function binOf(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.length <= 200) return value;
  throw new BadRequestError('bin 은 묶음 번호(정수)나 묶음 이름(글자)이어야 합니다');
}

/** 고객 장부 질의. 명세를 검증해 실행기에 넘긴다 — 줄 원본은 밖에서 정할 수 없다. */
@Injectable()
export class LedgerQueryService {
  constructor(private readonly runner: LedgerQueryRunner) {}

  async run(input: LedgerRunInput): Promise<LedgerResult> {
    return this.runner.run(parseLedgerSpec(input.spec), { zoom: input.zoom ?? 'm', bin: binOf(input.bin) });
  }

  async list(input: LedgerListInput): Promise<{ columns: string[]; rows: Scalar[][] }> {
    return this.runner.list(parseLedgerSpec(input.spec), { bin: binOf(input.bin) });
  }
}
