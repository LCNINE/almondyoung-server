import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../..');
const OWNER = 'core/design/Select.tsx';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name)
        ? [join(dir, e.name)]
        : []
  );
}

// 셀렉터는 Select 하나로만 만든다 — 기본 셀렉트는 발송 화면 창고 선택 모양과 갈린다
it('셀렉터는 core/design 의 Select 로만 만든다', () => {
  const found = files(SRC)
    .map((f) => relative(SRC, f))
    .filter((f) => f !== OWNER)
    .filter((f) => /<select\b/.test(readFileSync(join(SRC, f), 'utf8')));

  expect(found).toEqual([]);
});
