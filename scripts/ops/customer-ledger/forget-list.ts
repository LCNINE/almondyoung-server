/**
 * 대응표에서 지울 고객 코드 목록을 파일로 낸다 — 로컬의 대응표 정리가 읽는다.
 *
 * 지울 코드는 둘이다: 영구 삭제된 회원의 코드(`member-deleted`), 마지막 주문이 5년 지난 코드(`five-years`).
 * 지금 회원과 짝이 있는 코드는 내지 않는다. 파일에는 코드·날짜·사유만 있고 이름·번호는 없다.
 * 읽기만 한다 — DB 는 바꾸지 않는다(`--apply` 없음).
 *
 * 접속: `ANALYTICS_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.Db` 로 analytics DB 에 붙는다.
 *
 * 사용법:
 *   npx tsx scripts/ops/customer-ledger/forget-list.ts <out.csv>
 * 배포 환경에서는 deployments/lcnine/services 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/…`.
 */
import { chmodSync, writeFileSync } from 'fs';
import { connect } from './analytics-db';
import { seoulToday, selectForgetRows, toForgetCsv, type ForgetReason } from './forget-codes';

const FILE = process.argv.slice(2).find((arg) => !arg.startsWith('--'));

async function main(): Promise<void> {
  if (!FILE) throw new Error('낼 파일 경로를 줄 것: forget-list.ts <out.csv>');
  const today = seoulToday(new Date());
  const sql = await connect();
  try {
    const rows = await selectForgetRows(sql, today);
    writeFileSync(FILE, toForgetCsv(rows), { mode: 0o600 });
    // 이미 있던 파일이면 mode 가 먹지 않는다.
    chmodSync(FILE, 0o600);
    const count = (reason: ForgetReason) => rows.filter((row) => row.reason === reason).length.toLocaleString();
    console.log(`기준일 ${today} · 지울 코드 ${rows.length.toLocaleString()} (영구 삭제된 회원 ${count('member-deleted')} · 5년 지남 ${count('five-years')})`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
