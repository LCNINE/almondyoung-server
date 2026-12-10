import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 화면 용어(CONTEXT.md 의 화면 용어 절)가 되돌아오지 않게 막는다.
 * 작업자가 보는 글자는 상자·묶음이다. 박스·합포장이 다시 들어오면 빨갛다.
 *
 * 주석과 스펙·테스트 파일은 보지 않는다. 사람이 보는 글자가 아니다.
 * 이미 저장된 옛 값을 읽어야 하는 곳은 그 줄이나 그 묶음 바로 위에
 * `screen-terms: 옛 저장값` 주석을 단다. 표시는 다음 빈 줄까지 걸린다.
 */
const REPO = join(__dirname, '..', '..');
const ROOTS = ['apps/admin-web/src', 'native/warehouse-app/src', 'apps/core/src'];
const MARKER = 'screen-terms: 옛 저장값';

// 입고 엑셀의 열 이름은 거래처가 보내는 파일 그대로라 데이터다
const DATA_PATHS = ['features/inventory/inbound-shipments/lib/', 'modules/inventory/inbound-shipment/'];

// 아웃박스·샌드박스·체크박스처럼 낱말 일부인 박스는 뺀다
const BANNED = /(?<![가-힣])박스|합포장/;

function grepHits(): string[] {
  try {
    return execFileSync(
      'git',
      [
        'grep',
        '-nE',
        '박스|합포장',
        '--',
        ...ROOTS.flatMap((r) => [`${r}/*.ts`, `${r}/*.tsx`]),
        ':(exclude)*.spec.*',
        ':(exclude)*.test.*',
      ],
      { cwd: REPO, encoding: 'utf8' },
    )
      .split('\n')
      .filter(Boolean);
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

function isComment(line: string): boolean {
  return /^\s*(\/\/|\/?\*)/.test(line);
}

function marked(lines: string[], index: number): boolean {
  for (let i = index; i >= 0 && lines[i].trim() !== ''; i--) {
    if (lines[i].includes(MARKER)) return true;
  }

  return false;
}

describe('화면 용어', () => {
  it('admin-web·물류앱·core 의 화면 글자에 박스·합포장이 없다', () => {
    const files = new Map<string, string[]>();
    const violations = grepHits().filter((hit) => {
      const [file, lineNo, ...rest] = hit.split(':');
      const text = rest.join(':');

      if (DATA_PATHS.some((p) => file.includes(p)) || isComment(text) || !BANNED.test(text)) return false;

      const lines = files.get(file) ?? readFileSync(join(REPO, file), 'utf8').split('\n');

      files.set(file, lines);

      return !marked(lines, Number(lineNo) - 1);
    });

    expect(violations).toEqual([]);
  });

  it('낱말 일부와 주석은 걸지 않는다', () => {
    expect(BANNED.test("'아웃박스 재시도'")).toBe(false);
    expect(BANNED.test("label: '박스 수'")).toBe(true);
    expect(BANNED.test("'합포장'")).toBe(true);
    expect(isComment('  // 합포장 상자')).toBe(true);
  });
});
