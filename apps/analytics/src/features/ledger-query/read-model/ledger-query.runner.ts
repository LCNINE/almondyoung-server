import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import * as postgres from 'postgres';
import { BadRequestError, ServiceUnavailableError, TooManyRequestsError } from '@app/shared';
import type { LedgerSpec } from '../domain/ledger-spec';
import { compileLedgerCell, compileLedgerList, compileLedgerMatched, compileLedgerQuery, type LedgerZoom } from '../domain/ledger-sql';

/**
 * 견적 비용 한도. 이보다 비싸 보이는 질문은 돌리지 않는다.
 * 과거 줄 수십만 건에서 예시 질문들(domain/ledger-examples.ts)의 견적은 가장 큰 것이 십수만이었다 —
 * 그 열 배 남짓으로 잡았다. 줄 수가 몇 배로 늘면 `try-specs.ts` 로 다시 재서 올린다.
 */
export const LEDGER_MAX_COST = 2_000_000;
/** 돌고 있는 하나 말고 더 기다릴 수 있는 질문 수. */
export const LEDGER_QUEUE_LIMIT = 5;
export const LEDGER_ROW_LIMIT = 300;
export const LEDGER_LIST_LIMIT = 100_000;
export const LEDGER_MATCHED_LIMIT = 60;
export const LEDGER_CELL_LIMIT = 8;
/** 쿼리 시간 제한(초). 지시문(ledger-grammar.ts)도 이 값을 싣는다. */
export const LEDGER_TIMEOUT_SECONDS = 10;
const STATEMENT_TIMEOUT = `${LEDGER_TIMEOUT_SECONDS}s`;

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
  /** 돌린 쿼리 글. 바인드 변수 자리는 `$1::date` 꼴 그대로다(값은 싣지 않는다). */
  query: string;
  ms: number;
};

export type LedgerMatched = { count: number; names: { name: string; amount: number; customers: number }[] };
export type LedgerCell = { count: number; amount: number; items: { name: string; amount: number; qty: number }[] };

type Execute = (text: string, params: unknown[]) => Promise<Record<string, unknown>>;

export type LedgerRunnerOverrides = {
  url?: string;
  maxCost?: number;
  /** 쿼리 시간 제한(Postgres 표기). 기본 10s. */
  timeout?: string;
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

/**
 * 질문 하나를 돌리기 전에 접속을 깨끗이 한다.
 * 접속이 하나라 앞 질문이 세션에 남긴 것(설정·세션 잠금)이 있으면 다음 질문이 물려받는다 — 식 검사가 그런 식을
 * 막지만, 막지 못한 경우에도 견적 문턱이나 작업 메모리가 바뀐 채로 돌지 않게 매번 계정 기본값으로 되돌린다.
 */
export async function prepareLedgerTransaction(tx: postgres.TransactionSql, timeout: string): Promise<void> {
  await tx.unsafe('reset all');
  await tx.unsafe('select pg_advisory_unlock_all()');
  await tx.unsafe(`set local statement_timeout = '${timeout}'`);
}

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

/** 구간 경계를 읽기 쉽게: 만으로 떨어지면 «10만», 아니면 천 단위 쉼표. */
function edgeText(edge: number): string {
  const text = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 10 });
  return edge !== 0 && edge % 10_000 === 0 ? `${text(edge / 10_000)}만` : text(edge);
}

function binLabels(edges: readonly number[]): string[] {
  const texts = edges.map(edgeText);
  return [`${texts[0]} 미만`, ...texts.slice(0, -1).map((text, i) => `${text} ~ ${texts[i + 1]}`), `${texts[texts.length - 1]} 이상`];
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
    // as: 쿼리가 json_build_object 로 만든 모양이다(ledger-sql.ts) — 그 모양으로 읽고, 빠진 칸은 아래에서 기본값을 준다.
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
      query: text,
      ms: Date.now() - started,
    };
  }

  /**
   * 명세를 시험으로 돌려 본다. 결과는 한 줄로 자르고 버리지만 집계는 끝까지 돈다 — 보통 실행과 같은 비용 추정·
   * 시간 제한 아래서다. 오류는 run 과 같은 번역을 탄다(틀린 식·무거움은 400).
   */
  async check(spec: LedgerSpec, options: { source?: string } = {}): Promise<void> {
    const { text, params } = compileLedgerQuery(spec, { today: todayInSeoul(), zoom: 'y', bin: null, limit: 1, source: options.source });
    await this.queued(text, params);
  }

  async list(spec: LedgerSpec, options: { bin: number | string | null; source?: string }): Promise<{ columns: string[]; rows: Scalar[][] }> {
    const { text, params } = compileLedgerList(spec, { today: todayInSeoul(), bin: options.bin, limit: LEDGER_LIST_LIMIT, source: options.source });
    const columns = spec.grid?.columns ?? [];
    const rows = await this.queued(text, params);
    return {
      columns: ['customer_key', ...columns.map((c) => c.label ?? c.name)],
      // as: 명단 쿼리는 줄마다 `row json` 배열 하나를 돌려준다(compileLedgerList).
      rows: rows.map((row) => row.row as Scalar[]),
    };
  }

  /** 상품 이름 패턴에 걸린 이름들. 패턴이 없으면 DB 에 가지 않는다. */
  async matched(spec: LedgerSpec, options: { source?: string }): Promise<LedgerMatched> {
    if (spec.product_pattern === undefined) return { count: 0, names: [] };
    const { text, params } = compileLedgerMatched(spec, { today: todayInSeoul(), limit: LEDGER_MATCHED_LIMIT, source: options.source });
    const [row] = await this.queued(text, params);
    // as: 쿼리가 json_build_object 로 만든 모양이다(compileLedgerMatched).
    const raw = (isRecord(row) && isRecord(row.result) ? row.result : {}) as Partial<LedgerMatched>;
    return { count: Number(raw.count ?? 0), names: raw.names ?? [] };
  }

  /** 격자 칸 하나의 내역 — 그 고객이 그 기간에 산 것. */
  async cell(input: { key: string; period: string; zoom: LedgerZoom; source?: string }): Promise<LedgerCell> {
    const { text, params } = compileLedgerCell({ ...input, limit: LEDGER_CELL_LIMIT });
    const [row] = await this.queued(text, params);
    // as: 쿼리가 json_build_object 로 만든 모양이다(compileLedgerCell).
    const raw = (isRecord(row) && isRecord(row.result) ? row.result : {}) as Partial<LedgerCell>;
    return { count: Number(raw.count ?? 0), amount: Number(raw.amount ?? 0), items: raw.items ?? [] };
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
    const timeout = this.overrides.timeout ?? STATEMENT_TIMEOUT;
    return (text, params) =>
      sql.begin('read only', async (tx) => {
        await prepareLedgerTransaction(tx, timeout);
        // as: params 는 compile 이 만든 글자·수·날짜 글자뿐이다 — postgres.js 의 변수 타입으로 넘긴다.
        const plan = await tx.unsafe(`explain (format json) ${text}`, params as postgres.ParameterOrJSON<never>[]);
        const cost = Number(plan[0]?.['QUERY PLAN']?.[0]?.Plan?.['Total Cost'] ?? 0);
        if (cost > maxCost) throw new BadRequestError('질문이 너무 무겁습니다. 조건을 좁혀 주세요');
        const rows = await tx.unsafe(text, params as postgres.ParameterOrJSON<never>[]);
        return [...rows] as Record<string, unknown>[];
      });
  }

  /**
   * DB 오류를 «질문이 무겁다 / 식이 틀렸다 / 잠시 뒤 다시» 로 옮긴다. 나머지는 서버 고장이라 그대로 던진다(500).
   * 식 검사를 지난 식은 다른 표를 가리킬 수 없으므로, 뷰가 없거나(42P01) 권한이 없다(42501)는 오류는
   * 식 탓이 아니다 — 마이그 누락이거나 뷰를 다시 만들면서 전용 계정의 권한이 사라진 것이다.
   */
  private translate(error: unknown): unknown {
    const code = pgCode(error);
    if (code === undefined) return error;
    const heavy = () => new BadRequestError('질문이 너무 무겁습니다. 조건을 좁혀 주세요');
    if (code === '57014') return heavy(); // 시간 제한
    if (code === '53300') return new TooManyRequestsError('다른 질문을 계산하고 있습니다. 잠시 뒤 다시 물어 주세요'); // 접속 수 한도
    if (code.startsWith('53') || code.startsWith('54')) return heavy(); // 메모리·임시 파일·크기 한도
    if (code === '42P01' || code === '42501') return error;
    // 22: 값 오류(0 나누기·깨진 정규식·형 변환), 42: 문법·없는 칸·형 불일치, 0A: 못 쓰는 자리(조건 안의 창 함수 등) — 식이 틀린 것이다.
    if (code.startsWith('22') || code.startsWith('42') || code === '0A000') {
      const message = error instanceof Error ? error.message : String(error);
      return new BadRequestError(`식을 계산하지 못했습니다: ${message}`);
    }
    return error;
  }
}
