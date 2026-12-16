/**
 * 직배송·무한 SKU 를 쓰는 옵션의 판매 가능 수량을 한 번 다시 계산한다.
 * unlimitedStock 이 생긴 뒤 처음 배포할 때만 쓴다 — 그 뒤로는 재고·SKU 변경이 알아서 다시 계산한다.
 *
 *   DATABASE_URL=… DRY_RUN=1 npx tsx scripts/ops/recalc-unlimited-stock.ts
 *   DATABASE_URL=… npx tsx scripts/ops/recalc-unlimited-stock.ts
 *
 * 프로젝션이 그대로면 발행하지 않으니 다시 돌려도 된다.
 */
import postgres from 'postgres';
import { recalcSellableForSkus } from '../sellmate/recalc-sellable';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL 필요');

  const dryRun = process.env.DRY_RUN === '1';
  const client = postgres(url, { max: 1 });
  const rows = await client<{ id: string }[]>`
    SELECT id FROM skus WHERE stock_type IN ('drop_shipped', 'infinite')
  `;
  await client.end();

  const count = await recalcSellableForSkus(
    url,
    rows.map((r) => r.id),
    dryRun,
  );

  console.log(`SKU ${rows.length}개 → 대상 옵션 ${count}개${dryRun ? ' (DRY_RUN)' : ''}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
