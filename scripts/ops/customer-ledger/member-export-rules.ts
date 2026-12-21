/**
 * 회원 번호 내려받기의 규칙 — 어디에 쓸 수 있는가, 파일의 모양.
 *
 * DB·파일에 닿지 않는다. 내려받는 파일에는 이름·번호가 들어 있어 레포 안에는 쓰지 않는다.
 */
import * as path from 'path';

export type MemberRow = { userId: string; name: string; phone: string };

const HEADER = 'user_id,name,phone';

/** 레포 안이면 Error. 번호가 든 파일을 실수로 커밋할 자리에 쓰지 않는다. */
export function assertOutsideRepo(outPath: string, repoRoot: string): void {
  const fromRepo = path.relative(path.resolve(repoRoot), path.resolve(outPath));
  // 레포 밖이면 `..` 로 올라가야 닿는다. `..members` 같은 이름은 레포 안이라 칸 단위로 본다.
  const outside = fromRepo === '..' || fromRepo.startsWith(`..${path.sep}`) || path.isAbsolute(fromRepo);
  if (!outside) throw new Error('레포 안에는 쓰지 않는다 — 번호가 든 파일이다. --out 을 레포 밖 경로로 줄 것');
}

// RFC 4180 — 쉼표·따옴표·줄바꿈이 든 칸만 큰따옴표로 감싸고, 칸 안의 따옴표는 둘로 적는다.
function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toMembersCsv(rows: MemberRow[]): string {
  const lines = rows.map((row) => [row.userId, row.name, row.phone].map(cell).join(','));
  return [HEADER, ...lines].join('\n') + '\n';
}
