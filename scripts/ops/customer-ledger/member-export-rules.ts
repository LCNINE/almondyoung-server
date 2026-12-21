/**
 * 회원 번호 내려받기의 규칙 — 어디에 쓸 수 있는가, 파일의 모양.
 *
 * DB 에 닿지 않고 파일을 쓰지 않는다(경로 판정만 폴더와 git 을 본다).
 * 내려받는 파일에는 이름·번호가 들어 있어 레포 안에도, 다른 어떤 git 작업 트리 안에도 쓰지 않는다.
 */
import { execFileSync } from 'child_process';
import { realpathSync } from 'fs';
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

// 폴더가 git 작업 트리 안이면 'work-tree', `.git` 안이면 'git-dir'. git 이 없거나 git 과 무관한 폴더면 null.
function gitPlace(dir: string): 'work-tree' | 'git-dir' | null {
  let answer: string;
  try {
    answer = execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree', '--is-inside-git-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const [inWorkTree, inGitDir] = answer.split('\n').map((line) => line.trim());
  if (inWorkTree === 'true') return 'work-tree';
  return inGitDir === 'true' ? 'git-dir' : null;
}

/**
 * `--out` 을 쓸 수 있는 자리인지 보고 링크를 푼 경로를 돌려준다. 못 쓰는 자리면 Error.
 *
 * 링크를 푼 폴더로 판정한다 — 레포 밖에 둔 링크가 레포 안 폴더를 가리킬 수 있다.
 * 이 레포만이 아니라 어떤 git 작업 트리 안이든 거절한다 — 워크트리에서 돌리면 본 체크아웃은 «이 레포» 밖이다.
 */
export function resolveOut(out: string, repoRoot: string): string {
  const file = path.resolve(out);
  let dir: string;
  let root: string;
  try {
    dir = realpathSync(path.dirname(file));
  } catch {
    throw new Error('--out 의 폴더가 없다. 먼저 만들 것');
  }
  try {
    root = realpathSync(repoRoot);
  } catch {
    root = path.resolve(repoRoot);
  }
  const resolved = path.join(dir, path.basename(file));
  assertOutsideRepo(resolved, root);
  const place = gitPlace(dir);
  if (place === 'work-tree')
    throw new Error('git 작업 트리 안에는 쓰지 않는다 — 번호가 든 파일이다. --out 을 git 과 무관한 폴더로 줄 것');
  if (place === 'git-dir')
    throw new Error('.git 폴더 안에는 쓰지 않는다 — 번호가 든 파일이다. --out 을 git 과 무관한 폴더로 줄 것');
  return resolved;
}

// RFC 4180 — 쉼표·따옴표·줄바꿈이 든 칸만 큰따옴표로 감싸고, 칸 안의 따옴표는 둘로 적는다.
function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toMembersCsv(rows: MemberRow[]): string {
  const lines = rows.map((row) => [row.userId, row.name, row.phone].map(cell).join(','));
  return [HEADER, ...lines].join('\n') + '\n';
}
