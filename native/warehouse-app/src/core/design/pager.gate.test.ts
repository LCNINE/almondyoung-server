import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../..');
const OWNER = 'core/design/Pager.tsx';
const HANDMADE = [
  /aria-label=["']페이지["']/,
  /className=["']pager\b/,
  /\bpageButtons\(/,
  /\.(previousPage|nextPage)\(/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : []
  );
}

// 쪽 이동은 Pager 하나로만 만든다 — 따로 만들면 바닥 플로팅과 30쪽 묶음 규칙이 빠진다
it('쪽 이동은 core/design 의 Pager 로만 만든다', () => {
  const found = files(SRC)
    .map((f) => relative(SRC, f))
    .filter((f) => f !== OWNER)
    .filter((f) =>
      HANDMADE.some((re) => re.test(readFileSync(join(SRC, f), 'utf8')))
    );

  expect(found).toEqual([]);
});
