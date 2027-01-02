/**
 * 짝 파일(`links.csv`: 고객 코드 ↔ 회원 id)을 analytics 의 `ledger_customer_links` 에 올린다.
 *
 * 짝 파일은 `local/link_members.py` 가 만든다 — 이름·번호는 들어 있지 않다.
 * 회원 id 가 PK 라 같은 파일을 다시 올려도 줄이 늘지 않는다. 이미 있는 회원의 코드가 다르면 바꾼다(회원이 번호를 바꾼 경우).
 * 파일에 없는 회원의 짝은 지우지 않는다 — 지우는 일은 영구 삭제 이벤트를 받은 analytics 가 한다.
 * 코드가 바뀐 회원의 옛 코드에 짝도 과거 줄도 남지 않으면 그 코드를 지울 코드(`ledger_forgotten_codes`)에 적는다(「잊은 옛 코드」).
 * 올리는 동안 짝 표를 잠가 영구 삭제 처리·다른 올리기와 줄을 선다. 한 트랜잭션이다.
 *
 * 🔴 과거 줄을 만든 대응표와 다른 대응표로 만든 파일을 올리면 모든 회원이 엉뚱한 고객에 붙는다.
 * 그렇게 보이면(과거 줄에 있는 코드가 하나도 없다 · 이미 올린 짝의 코드가 대부분 바뀐다) 조회만이어도 1 로 끝나고 올리지 않는다.
 *
 * 접속: `ANALYTICS_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.Db` 로 analytics DB 에 붙는다.
 *
 * 사용법:
 *   npx tsx scripts/ops/customer-ledger/load-links.ts <links.csv>            # 조회만 (기본) — 무엇이 바뀔지 센다
 *   npx tsx scripts/ops/customer-ledger/load-links.ts <links.csv> --apply    # 올린다
 * 배포 환경에서는 deployments/lcnine/services 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/…`.
 */
import { readFileSync } from 'fs';
import type postgres from 'postgres';
import { connect } from './analytics-db';
import { parseLinksCsv, planLinks, wrongVaultReason, type LedgerLink } from './ledger-link-rules';
import { upsertLinks } from './upsert-links';

const APPLY = process.argv.includes('--apply');
const FILE = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const CHUNK = 1000;

type Sql = postgres.Sql;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** 회원 id → 지금 코드. 파일에 든 회원만 본다. */
async function storedLinks(sql: Sql, links: LedgerLink[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const part of chunks(links.map((link) => link.userId))) {
    const rows = await sql<{ user_id: string; customer_code: string }[]>`
      select user_id, customer_code from ledger_customer_links where user_id in ${sql(part)}`;
    for (const row of rows) found.set(row.user_id, row.customer_code);
  }
  return found;
}

/** 서로 다른 코드 가운데 과거 줄이 있는 코드 수. */
async function countCodesWithLines(sql: Sql, codes: string[]): Promise<number> {
  let count = 0;
  for (const part of chunks(codes)) {
    const [{ n }] = await sql<{ n: number }[]>`
      select count(distinct customer_code)::int as n from ledger_import_lines where customer_code in ${sql(part)}`;
    count += n;
  }
  return count;
}

async function countViewCustomers(sql: Sql): Promise<number> {
  const [{ customers }] = await sql<{ customers: string }[]>`select count(distinct customer_key)::text as customers from ledger_lines_v`;
  return Number(customers);
}

async function main(): Promise<void> {
  if (!FILE) throw new Error('짝 파일 경로를 줄 것: load-links.ts <links.csv> [--apply]');
  const links = parseLinksCsv(readFileSync(FILE, 'utf8'));
  const sql = await connect();
  try {
    const { fresh, same, moved } = planLinks(links, await storedLinks(sql, links));
    const codes = [...new Set(links.map((link) => link.customerCode))];
    const codesWithLines = await countCodesWithLines(sql, codes);
    console.log(`파일 짝 ${links.length.toLocaleString()} · 새로 ${fresh.length.toLocaleString()} · 그대로 ${same.toLocaleString()} · 코드 바뀜 ${moved.length.toLocaleString()}`);
    console.log(`파일의 코드 ${codes.length.toLocaleString()} · 그 가운데 과거 줄이 있는 코드 ${codesWithLines.toLocaleString()}`);
    console.log(`뷰의 고객 ${(await countViewCustomers(sql)).toLocaleString()}명 (적용 전)`);
    const reason = wrongVaultReason({ links: links.length, codesWithLines, same, moved: moved.length });
    if (reason) throw new Error(`${reason}. 올리지 않는다.`);
    if (!APPLY) {
      console.log('조회만 했다. 올리려면 --apply');
      return;
    }
    const { upserted, forgotten } = await upsertLinks(sql, links);
    console.log(`올린 짝 ${upserted.toLocaleString()} · 잊은 옛 코드 ${forgotten.toLocaleString()}`);
    console.log(`뷰의 고객 ${(await countViewCustomers(sql)).toLocaleString()}명 (적용 뒤)`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
