/**
 * 예시 명세를 전용 읽기 계정으로 돌려 «견적 비용 · 걸린 시간 · 근거 고객 수» 만 찍는다. 답의 숫자는 찍지 않는다.
 * 계산기를 켜기 전후, 데이터가 크게 늘었을 때 한도(`LEDGER_MAX_COST`)와 시간을 다시 재는 데 쓴다.
 *
 * 사용법:
 *   LEDGER_READER_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/try-specs.ts
 */
import postgres from 'postgres';
import { parseLedgerSpec } from '../../../apps/analytics/src/features/ledger-query/domain/ledger-spec';
import { compileLedgerQuery } from '../../../apps/analytics/src/features/ledger-query/domain/ledger-sql';
import { LEDGER_MAX_COST, LEDGER_ROW_LIMIT } from '../../../apps/analytics/src/features/ledger-query/read-model/ledger-query.runner';
import { EXAMPLE_SPECS } from './example-specs';

async function main(): Promise<void> {
  const url = process.env.LEDGER_READER_DATABASE_URL;
  if (!url) throw new Error('LEDGER_READER_DATABASE_URL 을 줄 것 (ledger_reader 계정)');
  const sql = postgres(url, { max: 1, connect_timeout: 20 });
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let worstCost = 0;
  try {
    for (const { question, spec } of EXAMPLE_SPECS) {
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
    console.log(`가장 큰 견적 ${worstCost.toLocaleString()} · 지금 한도 ${LEDGER_MAX_COST.toLocaleString()}`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
