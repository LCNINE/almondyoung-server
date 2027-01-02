import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { BadRequestError } from '@app/shared';
import { LEDGER_EXAMPLES } from '../domain/ledger-examples';
import { parseLedgerSpec } from '../domain/ledger-spec';
import { LedgerQueryRunner, prepareLedgerTransaction } from './ledger-query.runner';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="ledger-query.runner.integration"
 *
 * 꼬리표 붙인 고객 셋만 보는 뷰를 만들어 그 위에서 돈다(다른 줄이 있어도 답이 흔들리지 않는다).
 * 전용 계정으로도 보려면 LEDGER_READER_TEST_URL 을 함께 준다(scripts/ops/customer-ledger/create-reader-role.ts 로 만든 계정).
 */
const DATABASE_URL = process.env.DATABASE_URL;
const READER_URL = process.env.LEDGER_READER_TEST_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const itIfReader = READER_URL ? it : it.skip;

describeIfDb('LedgerQueryRunner (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const code = (letter: string) => `C-${tag.toUpperCase().replace(/[^A-Z2-7]/g, 'Q')}${letter.repeat(4)}`;
  const [A, B, C] = [code('A'), code('B'), code('C')];
  const source = `ledger_lines_itest_${tag}`;
  const today = new Date(Date.now() + 9 * 3600 * 1000);
  /** n 달 전의 15일 (한국 날짜 기준). 달 경계에 걸리지 않게 가운데 날을 쓴다. */
  const monthsAgo = (n: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - n, 15)).toISOString().slice(0, 10);

  let admin: postgres.Sql;
  let runner: LedgerQueryRunner;

  const spec = (over: Record<string, unknown>) =>
    parseLedgerSpec({ entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number', ...over });
  const run = (over: Record<string, unknown>, options: { zoom?: 'y' | 'q' | 'm'; bin?: number | string | null } = {}) =>
    runner.run(spec(over), { zoom: options.zoom ?? 'm', bin: options.bin ?? null, source });

  beforeAll(async () => {
    admin = postgres(DATABASE_URL as string, { max: 1 });
    const lines: Record<string, unknown>[] = [];
    let n = 0;
    const add = (customer: string, ago: number, amount: number, product: string) => {
      n += 1;
      lines.push({
        source_line_no: `${tag}-${n}`,
        customer_code: customer,
        order_no: `${tag}-o${n}`,
        channel: 'market',
        ordered_on: monthsAgo(ago),
        product_name: product,
        qty: 1,
        amount,
        order_amount: amount,
        first_in_order_product: true,
      });
    };
    for (let ago = 19; ago >= 8; ago -= 1) add(A, ago, 100_000, '테이프 T');
    for (let ago = 6; ago >= 1; ago -= 1) add(B, ago, 200_000, '글루 G');
    add(C, 3, 50_000, '테이프 T');
    await admin`insert into ledger_import_lines ${admin(lines)}`;
    await admin.unsafe(`create view ${source} as select * from ledger_lines_v where customer_key in ('${A}', '${B}', '${C}')`);
    // 같은 모양이지만 전용 계정에 권한을 주지 않은 뷰 — 권한 밖을 가리켰을 때를 본다.
    await admin.unsafe(`create view ${source}_locked as select * from ${source}`);
    if (READER_URL) await admin.unsafe(`grant select on ${source} to ledger_reader`);
    runner = LedgerQueryRunner.forTest({ url: DATABASE_URL as string });
  });

  afterAll(async () => {
    await runner.onModuleDestroy();
    await admin.unsafe(`drop view if exists ${source}_locked`);
    await admin.unsafe(`drop view if exists ${source}`);
    await admin`delete from ledger_import_lines where source_line_no like ${`${tag}-%`}`;
    await admin.end();
  });

  const bigAndGone = {
    values: [
      { name: 'total', expr: 'sum(amount)' },
      { name: 'recent', expr: "coalesce(sum(amount) filter (where ordered_on > {today} - interval '6 months'), 0)" },
    ],
    filter: 'total >= 1000000',
    measures: [
      { name: 'gone', expr: 'count(*) filter (where recent = 0)', label: '끊긴 고객', unit: '명' },
      { name: 'base', expr: 'count(*)', label: '100만원 이상' },
      { name: 'pct', expr: 'round(100.0 * count(*) filter (where recent = 0) / nullif(count(*), 0))', label: '비율', unit: '%' },
    ],
    focus: 'recent = 0',
    grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }] },
  };

  it('숫자: 100만원 이상 쓴 고객 중 최근 6개월 주문이 없는 고객', async () => {
    const result = await run(bigAndGone);
    expect(result.answer).toEqual([1, 2, 50]);
    expect(result.total).toBe(1);
    expect(result.rows).toEqual([{ key: A, cols: [1_200_000] }]);
    expect(result.measures.map((m) => m.label)).toEqual(['끊긴 고객', '100만원 이상', '비율']);
    expect(result.columns).toEqual([{ name: 'total', label: '누적', money: true }]);
    expect(result.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  const byTotal = {
    shape: 'bars',
    bins: { on: 'total', edges: [100_000, 1_000_000] },
    measures: [{ name: 'n', expr: 'count(*)', label: '고객 수' }],
    grid: { sort: 'total desc' },
  };

  it('묶음: 누적 금액 구간별 고객 수 — 빈 구간은 없다', async () => {
    const result = await run(byTotal);
    expect(result.answer).toEqual([
      { bin: 0, label: '10만 미만', values: [1] },
      { bin: 2, label: '100만 이상', values: [2] },
    ]);
    expect(result.total).toBe(3);
  });

  it('묶음을 고르면 근거가 그 구간만 남는다', async () => {
    const result = await run(byTotal, { bin: 0 });
    expect(result.total).toBe(1);
    expect(result.rows.map((r) => r.key)).toEqual([C]);
  });

  it('식으로 묶는다', async () => {
    const result = await run({
      shape: 'bars',
      values: [{ name: 'n', expr: 'count(*)' }],
      group_by: "case when n >= 6 then '자주' else '가끔' end",
      measures: [{ name: 'c', expr: 'count(*)' }],
    });
    expect(result.answer).toEqual([
      { bin: '가끔', label: '가끔', values: [1] },
      { bin: '자주', label: '자주', values: [2] },
    ]);
    expect((await run({ shape: 'bars', values: [{ name: 'n', expr: 'count(*)' }], group_by: "case when n >= 6 then '자주' else '가끔' end" }, { bin: '가끔' })).total).toBe(1);
  });

  it('상품 패턴은 줄을 거르지 않고 표시만 한다', async () => {
    const result = await run({
      product_pattern: '테이프',
      values: [
        { name: 'tape', expr: 'count(*) filter (where is_match)' },
        { name: 'total', expr: 'sum(amount)' },
      ],
      filter: 'tape > 0',
      grid: { sort: 'total desc', columns: [{ name: 'tape' }, { name: 'total' }] },
    });
    expect(result.rows).toEqual([
      { key: A, cols: [12, 1_200_000] },
      { key: C, cols: [1, 50_000] },
    ]);
    expect(result.columns.map((c) => c.label)).toEqual(['tape', 'total']);
  });

  it('순위: 누적 상위 1명', async () => {
    const result = await run({ rank: [{ name: 'rk', expr: 'row_number() over (order by total desc)' }], rank_filter: 'rk <= 1' });
    expect(result.total).toBe(1);
    expect([A, B]).toContain(result.rows[0].key);
  });

  it('기간별 값: 가장 많이 산 달의 금액', async () => {
    const result = await run({
      per_period: { unit: 'month', values: [{ name: 'amt', expr: 'sum(amount)' }] },
      values: [{ name: 'peak', expr: 'max(amt)' }],
      measures: [{ name: 'top', expr: 'max(peak)' }],
    });
    expect(result.answer).toEqual([200_000]);
  });

  it('격자 칸은 고른 단위로 묶인다', async () => {
    const yearly = await run(bigAndGone, { zoom: 'y' });
    expect(yearly.cells.length).toBeLessThanOrEqual(3);
    expect(yearly.cells.every(([key, period]) => key === A && /^\d{4}-01-01$/.test(period))).toBe(true);
    expect(yearly.cells.reduce((sum, cell) => sum + cell[2], 0)).toBe(1_200_000);
    expect((await run(bigAndGone)).cells).toHaveLength(12);
  });

  it('추이: 달마다 주문한 고객 수', async () => {
    const result = await run({ shape: 'trend', trend: { value: 'customers' } });
    const lastMonth = `${monthsAgo(1).slice(0, 7)}-01`;
    expect(result.trend.find(([period]) => period === lastMonth)).toEqual([lastMonth, 1]);
    const threeAgo = `${monthsAgo(3).slice(0, 7)}-01`;
    expect(result.trend.find(([period]) => period === threeAgo)).toEqual([threeAgo, 2]);
  });

  it('조건에 맞는 고객이 없으면 0 과 빈 배열이다', async () => {
    const result = await run({ filter: 'total > 999999999' });
    expect(result.answer).toEqual([0]);
    expect(result.total).toBe(0);
    expect(result.rows).toEqual([]);
    expect(result.cells).toEqual([]);
    expect(result.trend).toEqual([]);
  });

  it('0 으로 나누는 식은 400 이고 다음 질문은 정상이다', async () => {
    await expect(run({ derived: [{ name: 'bad', expr: '1 / (total - total)' }] })).rejects.toThrow(BadRequestError);
    await expect(run({ derived: [{ name: 'bad', expr: '1 / (total - total)' }] })).rejects.toThrow(/식을 계산하지 못했습니다/);
    expect((await run({})).total).toBe(3);
  });

  it('모르는 이름을 쓰는 식은 DB 에 가기 전에 400 이다', () => {
    expect(() => spec({ filter: 'nope > 1' })).toThrow(BadRequestError);
  });

  it('형이 안 맞는 식은 400 이다', async () => {
    await expect(run({ filter: "total > 'abc'::int" })).rejects.toThrow(/식을 계산하지 못했습니다/);
    // 앞 단계의 값을 뒤 단계에서만 쓸 수 있다 — 고객별 값을 줄 조건에 쓰면 DB 가 모른다고 한다.
    await expect(run({ lines_where: 'total > 0' })).rejects.toThrow(/식을 계산하지 못했습니다/);
  });

  it('깨진 정규식 패턴은 400 이다', async () => {
    await expect(run({ product_pattern: '(', values: [{ name: 'm', expr: 'count(*) filter (where is_match)' }] })).rejects.toThrow(BadRequestError);
  });

  it('패턴의 따옴표는 그대로 글자다', async () => {
    const result = await run({
      product_pattern: "a'b; drop table x",
      values: [{ name: 'm', expr: 'count(*) filter (where is_match)' }],
      measures: [{ name: 's', expr: 'sum(m)' }],
    });
    expect(result.answer).toEqual([0]);
  });

  it('견적이 한도를 넘으면 돌리지 않는다', async () => {
    const strict = LedgerQueryRunner.forTest({ url: DATABASE_URL as string, maxCost: 1 });
    await expect(strict.run(spec({}), { zoom: 'm', bin: null, source })).rejects.toThrow(/너무 무겁습니다/);
    await strict.onModuleDestroy();
  });

  it('시간 제한에 걸리면 무겁다고 답하고 다음 질문은 정상이다', async () => {
    const hasty = LedgerQueryRunner.forTest({ url: DATABASE_URL as string, timeout: '1ms' });
    await expect(hasty.run(spec({}), { zoom: 'm', bin: null, source })).rejects.toThrow(/너무 무겁습니다/);
    await hasty.onModuleDestroy();
    expect((await run({})).total).toBe(3);
  });

  it('뷰가 없으면 식이 틀렸다고 하지 않는다 — 마이그 누락은 서버 고장이다', async () => {
    const failure = await runner.run(spec({}), { zoom: 'm', bin: null, source: 'ledger_lines_missing' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BadRequestError);
  });

  it('앞 질문이 바꾼 세션 설정은 다음 질문 전에 되돌린다', async () => {
    const [{ work_mem: before }] = await admin.unsafe('show work_mem');
    await admin.unsafe("set work_mem = '1GB'");
    await admin.unsafe('set cpu_tuple_cost = 0');
    const seen = await admin.begin('read only', async (tx) => {
      await prepareLedgerTransaction(tx, '10s');
      return {
        workMem: (await tx.unsafe('show work_mem'))[0].work_mem as string,
        tupleCost: (await tx.unsafe('show cpu_tuple_cost'))[0].cpu_tuple_cost as string,
        timeout: (await tx.unsafe('show statement_timeout'))[0].statement_timeout as string,
      };
    });
    expect(seen).toEqual({ workMem: before, tupleCost: '0.01', timeout: '10s' });
  });

  it('묶음이 많아도 답은 200개까지다', async () => {
    const result = await run({ shape: 'bars', group_by: 'id', measures: [{ name: 'n', expr: 'count(*)' }] });
    expect(result.answer).toHaveLength(3);
  });

  it('답에 돌린 쿼리 글이 실린다', async () => {
    const result = await run({});
    expect(result.query.startsWith('with l as')).toBe(true);
    expect(result.query).not.toContain(';');
    expect(result.query).toContain(source);
  });

  describe('패턴에 걸린 상품 이름', () => {
    const matched = (over: Record<string, unknown>) => runner.matched(spec(over), { source });

    it('걸린 이름과 금액·고객 수를 준다', async () => {
      expect(await matched({ product_pattern: '테이프' })).toEqual({ count: 1, names: [{ name: '테이프 T', amount: 1_250_000, customers: 2 }] });
    });

    it('금액 큰 순이다', async () => {
      const both = await matched({ product_pattern: '테이프|글루' });
      expect(both.count).toBe(2);
      expect(both.names.map((n) => n.name)).toEqual(['테이프 T', '글루 G']);
    });

    it('제외 패턴을 지킨다', async () => {
      expect((await matched({ product_pattern: '테이프|글루', product_exclude: '글루' })).names.map((n) => n.name)).toEqual(['테이프 T']);
    });

    it('패턴이 없으면 DB 에 가지 않고 빈 답이다', async () => {
      const calls: string[] = [];
      const offline = LedgerQueryRunner.forTest({ url: 'postgresql://unused', execute: async (text) => { calls.push(text); return {}; } });
      expect(await offline.matched(spec({}), {})).toEqual({ count: 0, names: [] });
      expect(calls).toEqual([]);
    });

    it('깨진 정규식은 400 이다', async () => {
      await expect(matched({ product_pattern: '(' })).rejects.toThrow(BadRequestError);
    });
  });

  describe('격자 칸의 내역', () => {
    it('그 고객이 그 달에 산 것을 준다', async () => {
      const period = `${monthsAgo(8).slice(0, 7)}-01`;
      expect(await runner.cell({ key: A, period, zoom: 'm', source })).toEqual({
        count: 1,
        amount: 100_000,
        items: [{ name: '테이프 T', amount: 100_000, qty: 1 }],
      });
    });

    it('연 단위는 그 해 전체다', async () => {
      const year = monthsAgo(3).slice(0, 4);
      const got = await runner.cell({ key: B, period: `${year}-01-01`, zoom: 'y', source });
      const expected = [1, 2, 3, 4, 5, 6].filter((ago) => monthsAgo(ago).startsWith(year)).length * 200_000;
      expect(got.amount).toBe(expected);
    });

    it('분기 단위는 그 분기의 석 달이다 — 격자의 분기 칸과 같은 금액', async () => {
      const quarterly = await run({ filter: 'total > 1000000', product_pattern: '글루' }, { zoom: 'q' });
      expect(quarterly.cells.length).toBeGreaterThan(0);
      for (const [key, period, amount] of quarterly.cells) {
        expect((await runner.cell({ key, period, zoom: 'q', source })).amount).toBe(amount);
      }
    });

    it('없는 고객·따옴표 든 키는 빈 답이다', async () => {
      const empty = { count: 0, amount: 0, items: [] };
      expect(await runner.cell({ key: 'C-NOBODY', period: '2026-01-01', zoom: 'm', source })).toEqual(empty);
      expect(await runner.cell({ key: "x' or '1'='1", period: '2026-01-01', zoom: 'm', source })).toEqual(empty);
    });
  });

  describe('시험 실행(check)', () => {
    it('예시 명세는 통과한다', async () => {
      await expect(runner.check(parseLedgerSpec(LEDGER_EXAMPLES[0].spec), { source })).resolves.toBeUndefined();
    });

    it('DB 가 모르는 칸을 쓴 식은 400 이다', async () => {
      // 고객별 값(total)을 줄 조건에 쓰면 명세 검사는 지나도 DB 가 그런 칸이 없다고 한다.
      const failure = await runner.check(spec({ lines_where: 'total > 0' }), { source }).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(BadRequestError);
      expect(failure).toHaveProperty('message', expect.stringMatching(/^식을 계산하지 못했습니다/));
    });
  });

  it('명단은 근거 고객 전체다', async () => {
    const list = await runner.list(spec({ grid: { sort: 'total desc, id', columns: [{ name: 'total', label: '누적' }] } }), { bin: null, source });
    expect(list.columns).toEqual(['customer_key', '누적']);
    expect(list.rows).toHaveLength(3);
    expect(list.rows[2]).toEqual([C, 50_000]);
  });

  itIfReader('전용 계정이 권한 밖을 만나면 400 이 아니라 서버 오류다', async () => {
    const reader = LedgerQueryRunner.forTest({ url: READER_URL as string });
    expect((await reader.run(spec({}), { zoom: 'm', bin: null, source })).total).toBe(3);
    // 식으로는 다른 곳을 가리킬 수 없으므로, 권한 오류는 «식이 틀렸다» 가 아니라 서버 쪽 문제(뷰 권한이 사라짐)다.
    const failure = await reader.run(spec({}), { zoom: 'm', bin: null, source: `${source}_locked` }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BadRequestError);
    await reader.onModuleDestroy();
  });
});
