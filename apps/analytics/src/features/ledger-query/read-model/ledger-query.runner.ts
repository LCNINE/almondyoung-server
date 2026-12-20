import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import * as postgres from 'postgres';
import { BadRequestError, ServiceUnavailableError, TooManyRequestsError } from '@app/shared';
import type { LedgerSpec } from '../domain/ledger-spec';
import { compileLedgerList, compileLedgerQuery, type LedgerZoom } from '../domain/ledger-sql';

/**
 * 견적 비용 한도. 이보다 비싸 보이는 질문은 돌리지 않는다.
 * 과거 줄 수십만 건에서 예시 질문들(scripts/ops/customer-ledger/example-specs.ts)의 견적은 가장 큰 것이 십수만이었다 —
 * 그 열 배 남짓으로 잡았다. 줄 수가 몇 배로 늘면 `try-specs.ts` 로 다시 재서 올린다.
 */
export const LEDGER_MAX_COST = 2_000_000;
/** 돌고 있는 하나 말고 더 기다릴 수 있는 질문 수. */
export const LEDGER_QUEUE_LIMIT = 5;
export const LEDGER_ROW_LIMIT = 300;
export const LEDGER_LIST_LIMIT = 100_000;
const STATEMENT_TIMEOUT = '10s';

export const LEDGER_RUNNER_OVERRIDES = Symbol('LEDGER_RUNNER_OVERRIDES');

export type Scalar = number | string | null;

export type LedgerResult = {
  today: string;
  measures: { name: string; label: string; unit?: string; money?: boolean }[];
  answer: Scalar[] | { bin: number | string; label: string; values: Scalar[] }[];
  total: number;
  columns: { name: string; label: string; money?: boolean }[];
  rows: { key: string; cols: Scalar[] }[];
  cells: [string, string, number][];
  trend: [string, number][];
  ms: number;
};

type Execute = (text: string, params: unknown[]) => Promise<Record<string, unknown>>;

export type LedgerRunnerOverrides = {
  url?: string;
  maxCost?: number;
  /** 테스트용 — DB 대신 부른다. */
  execute?: Execute;
};

type RawResult = {
  answer: Scalar[] | { bin: number | string; values: Scalar[] }[] | null;
  total: number;
  rows: { key: string; cols: Scalar[] }[];
  cells: [string, string, number][];
  trend: [string, number][];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function pgCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/** 한국 날짜의 오늘. */
function todayInSeoul(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function binLabels(edges: readonly number[]): string[] {
  return [`${edges[0]} 미만`, ...edges.slice(0, -1).map((edge, i) => `${edge} ~ ${edges[i + 1]}`), `${edges[edges.length - 1]} 이상`];
}

/**
 * 명세를 전용 읽기 계정으로 돌린다.
 *
 * - 접속은 앱의 DB 접속과 따로다(`LEDGER_READER_DATABASE_URL`). 그 계정은 `ledger_lines_v` 하나만 읽는다.
 *   값이 없으면 기능이 꺼진 것으로 답하고, 앱 기동은 막지 않는다.
 * - 접속이 하나라 한 번에 하나만 돈다. 기다리는 줄이 길면 더 받지 않는다.
 * - 돌리기 전에 실행 계획의 견적을 보고 지나치면 돌리지 않는다. 시간 제한은 계정과 트랜잭션에 겹쳐 건다.
 */
@Injectable()
export class LedgerQueryRunner implements OnModuleDestroy {
  private sql: postgres.Sql | null = null;
  private pending = 0;

  constructor(@Optional() @Inject(LEDGER_RUNNER_OVERRIDES) private readonly overrides: LedgerRunnerOverrides = {}) {}

  static forTest(overrides: LedgerRunnerOverrides): LedgerQueryRunner {
    return new LedgerQueryRunner(overrides);
  }

  async onModuleDestroy(): Promise<void> {
    await this.sql?.end({ timeout: 5 });
    this.sql = null;
  }

  async run(spec: LedgerSpec, options: { zoom: LedgerZoom; bin: number | string | null; source?: string }): Promise<LedgerResult> {
    const today = todayInSeoul();
    const { text, params } = compileLedgerQuery(spec, { today, zoom: options.zoom, bin: options.bin, limit: LEDGER_ROW_LIMIT, source: options.source });
    const started = Date.now();
    const [row] = await this.queued(text, params);
    const raw = (isRecord(row) && isRecord(row.result) ? row.result : {}) as Partial<RawResult>;

    const measures = (spec.measures ?? [{ name: 'n', expr: 'count(*)', label: '수' }]).map((m) => ({
      name: m.name,
      label: m.label ?? m.name,
      ...('unit' in m && m.unit !== undefined ? { unit: m.unit } : {}),
      ...('money' in m && m.money !== undefined ? { money: m.money } : {}),
    }));
    const labels = spec.bins ? binLabels(spec.bins.edges) : null;
    const grouped = spec.bins !== undefined || spec.group_by !== undefined;
    const answer = grouped
      ? ((raw.answer ?? []) as { bin: number | string; values: Scalar[] }[]).map((group) => ({
          bin: group.bin,
          label: labels ? labels[Number(group.bin)] : String(group.bin),
          values: group.values,
        }))
      : ((raw.answer ?? measures.map(() => 0)) as Scalar[]);

    return {
      today,
      measures,
      answer,
      total: Number(raw.total ?? 0),
      columns: (spec.grid?.columns ?? []).map((c) => ({ name: c.name, label: c.label ?? c.name, ...(c.money !== undefined ? { money: c.money } : {}) })),
      rows: raw.rows ?? [],
      cells: raw.cells ?? [],
      trend: raw.trend ?? [],
      ms: Date.now() - started,
    };
  }

  async list(spec: LedgerSpec, options: { bin: number | string | null; source?: string }): Promise<{ columns: string[]; rows: Scalar[][] }> {
    const { text, params } = compileLedgerList(spec, { today: todayInSeoul(), bin: options.bin, limit: LEDGER_LIST_LIMIT, source: options.source });
    const columns = spec.grid?.columns ?? [];
    const rows = await this.queued(text, params);
    return {
      columns: ['customer_key', ...columns.map((c) => c.label ?? c.name)],
      rows: rows.map((row) => row.row as Scalar[]),
    };
  }

  private async queued(text: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    const execute = this.overrides.execute ? this.wrapOverride(this.overrides.execute) : this.connect();
    if (this.pending > LEDGER_QUEUE_LIMIT) throw new TooManyRequestsError('다른 질문을 계산하고 있습니다. 잠시 뒤 다시 물어 주세요');
    this.pending += 1;
    try {
      return await execute(text, params);
    } catch (error) {
      throw this.translate(error);
    } finally {
      this.pending -= 1;
    }
  }

  private wrapOverride(execute: Execute): (text: string, params: unknown[]) => Promise<Record<string, unknown>[]> {
    return async (text, params) => [await execute(text, params)];
  }

  private connect(): (text: string, params: unknown[]) => Promise<Record<string, unknown>[]> {
    const url = this.overrides.url ?? process.env.LEDGER_READER_DATABASE_URL;
    if (!url) throw new ServiceUnavailableError('고객 장부 질의가 켜져 있지 않습니다');
    // 접속 하나 = 한 번에 하나. 나머지는 이 접속 뒤에 줄 선다.
    this.sql ??= postgres(url, { max: 1, connect_timeout: 10, idle_timeout: 60, onnotice: () => undefined });
    const sql = this.sql;
    const maxCost = this.overrides.maxCost ?? LEDGER_MAX_COST;
    return (text, params) =>
      sql.begin('read only', async (tx) => {
        await tx.unsafe(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
        const plan = await tx.unsafe(`explain (format json) ${text}`, params as postgres.ParameterOrJSON<never>[]);
        const cost = Number(plan[0]?.['QUERY PLAN']?.[0]?.Plan?.['Total Cost'] ?? 0);
        if (cost > maxCost) throw new BadRequestError('질문이 너무 무겁습니다. 조건을 좁혀 주세요');
        const rows = await tx.unsafe(text, params as postgres.ParameterOrJSON<never>[]);
        return [...rows] as Record<string, unknown>[];
      });
  }

  private translate(error: unknown): unknown {
    const code = pgCode(error);
    if (code === undefined) return error;
    if (code === '57014') return new BadRequestError('질문이 너무 무겁습니다. 조건을 좁혀 주세요');
    if (code === '42501') return new BadRequestError('읽을 수 없는 곳을 가리키는 식입니다');
    // 22: 값 오류(0 나누기·깨진 정규식·형 변환), 42: 문법·없는 칸·형 불일치 — 식이 틀린 것이다.
    if (code.startsWith('22') || code.startsWith('42')) {
      const message = error instanceof Error ? error.message : String(error);
      return new BadRequestError(`식을 계산하지 못했습니다: ${message}`);
    }
    return error;
  }
}
