/**
 * 예시 명세를 전용 읽기 계정으로 돌려 «견적 비용 · 걸린 시간 · 근거 고객 수» 만 찍는다. 답의 숫자는 찍지 않는다.
 * 끝에 화면이 부르는 작은 쿼리 둘(패턴에 걸린 상품 이름, 격자 칸의 내역)도 잰다.
 * 계산기를 켜기 전후, 데이터가 크게 늘었을 때 한도(`LEDGER_MAX_COST`)와 시간을 다시 재는 데 쓴다.
 *
 * 사용법:
 *   LEDGER_READER_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/try-specs.ts
 */
import postgres from 'postgres';
import { parseLedgerSpec } from '../../../apps/analytics/src/features/ledger-query/domain/ledger-spec';
import { compileLedgerCell, compileLedgerMatched, compileLedgerQuery } from '../../../apps/analytics/src/features/ledger-query/domain/ledger-sql';
import { LEDGER_MAX_COST, LEDGER_ROW_LIMIT } from '../../../apps/analytics/src/features/ledger-query/read-model/ledger-query.runner';
import { LEDGER_EXAMPLES } from '../../../apps/analytics/src/features/ledger-query/domain/ledger-examples';

async function main(): Promise<void> {
  const url = process.env.LEDGER_READER_DATABASE_URL;
  if (!url) throw new Error('LEDGER_READER_DATABASE_URL 을 줄 것 (ledger_reader 계정)');
  const sql = postgres(url, { max: 1, connect_timeout: 20 });
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let worstCost = 0;
  try {
    for (const { question, spec } of LEDGER_EXAMPLES) {
      const { text, params } = compileLedgerQuery(parseLedgerSpec(spec), { today, zoom: 'm', bin: null, limit: LEDGER_ROW_LIMIT });
      const values = params as postgres.ParameterOrJSON<never>[];
      const plan = await sql.unsafe(`explain (format json) ${text}`, values);
      const cost = Math.round(Number(plan[0]?.['QUERY PLAN']?.[0]?.Plan?.['Total Cost'] ?? 0));
      worstCost = Math.max(worstCost, cost);
      const started = Date.now();
      const [row] = await sql.unsafe(text, values);
      const result = row?.result as { total?: number; cells?: unknown[] } | undefined;
      console.log(
        `견적 ${cost.toLocaleString().padStart(11)} · ${String(Date.now() - started).padStart(5)}ms · 근거 ${String(result?.total ?? 0).padStart(6)} · 칸 ${String(result?.cells?.length ?? 0).padStart(5)} · ${question}`,
      );
    }
    const timed = async (label: string, query: { text: string; params: unknown[] }) => {
      const values = query.params as postgres.ParameterOrJSON<never>[];
      const plan = await sql.unsafe(`explain (format json) ${query.text}`, values);
      const cost = Math.round(Number(plan[0]?.['QUERY PLAN']?.[0]?.Plan?.['Total Cost'] ?? 0));
      worstCost = Math.max(worstCost, cost);
      const started = Date.now();
      const [row] = await sql.unsafe(query.text, values);
      console.log(`견적 ${cost.toLocaleString().padStart(11)} · ${String(Date.now() - started).padStart(5)}ms · ${label}`);
      return row?.result as Record<string, unknown> | undefined;
    };
    const withPattern = LEDGER_EXAMPLES.find((example) => typeof example.spec.product_pattern === 'string');
    if (withPattern) {
      const spec = parseLedgerSpec(withPattern.spec);
      await timed('패턴에 걸린 상품 이름', compileLedgerMatched(spec, { today, limit: 60 }));
      const grid = await timed('(칸을 고르려고 한 번 더)', compileLedgerQuery(spec, { today, zoom: 'm', bin: null, limit: LEDGER_ROW_LIMIT }));
      const first = (grid?.cells as [string, string, number][] | undefined)?.[0];
      if (first) {
        await timed('격자 칸의 내역(월)', compileLedgerCell({ key: first[0], period: first[1], zoom: 'm', limit: 8 }));
        await timed('격자 칸의 내역(연)', compileLedgerCell({ key: first[0], period: `${first[1].slice(0, 4)}-01-01`, zoom: 'y', limit: 8 }));
      }
    }
    console.log(`가장 큰 견적 ${worstCost.toLocaleString()} · 지금 한도 ${LEDGER_MAX_COST.toLocaleString()}`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
