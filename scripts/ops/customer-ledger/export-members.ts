/**
 * 한 테넌트의 회원 id·이름·전화번호를 레포 밖 파일로 내려받는다 — 로컬의 회원 짝짓기가 읽고 지운다.
 *
 * 🔴 내는 파일은 개인정보다. 레포 안 경로는 거절하고, 파일은 0600 으로만 쓰며, 화면에는 건수만 찍는다.
 * 탈퇴한 회원과 번호가 없는 회원은 내지 않는다. 읽기만 한다 — 읽기 전용 트랜잭션으로 한 번 조회한다.
 * 그 테넌트의 회원이 0 이면 파일을 만들지 않고 1 로 끝난다. 기본 테넌트는 없다 — `--tenant` 는 필수다.
 *
 * 접속: `USER_SERVICE_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.IdpDb` 로 user_service DB 에 붙는다.
 *
 * 사용법:
 *   npx tsx scripts/ops/customer-ledger/export-members.ts --tenant <id> --out <레포 밖 경로>
 * 배포 환경에서는 터널을 띄우고 deployments/lcnine/auth 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/…`.
 */
import { closeSync, openSync, realpathSync, renameSync, rmSync, writeSync } from 'fs';
import * as path from 'path';
import { connect, linkedResource, readOnly } from '../cutover-preflight/db';
import { assertOutsideRepo, toMembersCsv, type MemberRow } from './member-export-rules';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const USAGE = 'export-members.ts --tenant <id> --out <레포 밖 경로>';

function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  const value = at === -1 ? undefined : process.argv[at + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

// 링크를 푼 경로로 판정한다 — 레포 밖에 둔 링크가 레포 안 폴더를 가리킬 수 있다.
function resolveOut(out: string): string {
  const file = path.resolve(out);
  let dir: string;
  try {
    dir = realpathSync(path.dirname(file));
  } catch {
    throw new Error('--out 의 폴더가 없다. 먼저 만들 것');
  }
  const resolved = path.join(dir, path.basename(file));
  assertOutsideRepo(resolved, realpathSync(REPO_ROOT));
  return resolved;
}

// 새 파일을 0600 으로 만들어 다 쓴 뒤 이름을 바꾼다 — 이미 있던 파일의 넓은 권한으로 내용이 잠깐도 보이지 않는다.
function writePrivate(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, text);
    closeSync(fd);
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

async function main(): Promise<void> {
  const tenant = option('--tenant');
  const out = option('--out');
  if (!tenant) throw new Error(`테넌트를 줄 것(기본 테넌트는 없다): ${USAGE}`);
  if (!out) throw new Error(`낼 파일 경로를 줄 것: ${USAGE}`);
  const file = resolveOut(out);

  const sql = connect(process.env.USER_SERVICE_DATABASE_URL, await linkedResource('IdpDb'), 'user_service');
  if (!sql)
    throw new Error('user-service DB 접속 정보가 없다 — USER_SERVICE_DATABASE_URL 을 주거나 sst shell 안에서 돌릴 것');
  try {
    let rows: MemberRow[] = [];
    await readOnly(sql, async (tx) => {
      const found = await tx<{ user_id: string; name: string; phone: string }[]>`
        select u.id::text as user_id, u.username as name, p.phone_number as phone
        from users u join profiles p on p.user_id = u.id
        where u.tenant_id = ${tenant} and u.deleted_at is null and p.phone_number is not null and p.phone_number <> ''`;
      rows = found.map((row) => ({ userId: row.user_id, name: row.name, phone: row.phone }));
    });
    if (rows.length === 0)
      throw new Error('그 테넌트의 회원이 0명이다 — 파일을 만들지 않았다. --tenant 값을 확인할 것');
    writePrivate(file, toMembersCsv(rows));
    console.log(`회원 ${rows.length.toLocaleString()}명`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
