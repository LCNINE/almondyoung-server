import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * 미리보기는 `allocate` 와 같은 함수를 가상 입력으로 돌릴 뿐이다 — 규칙을 한 벌 더 쓰거나 예약에서 온 값을 읽지 않는다.
 * (`stock-allocation/allocation-purity.guard.spec.ts` 의 같은 뜻 — 파일 텍스트 정규식 검사다.)
 */
const source = readFileSync(join(__dirname, 'tier-change.preview.ts'), 'utf8');
const imports = [...source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)';/gms)].map((m) => ({
  typeOnly: Boolean(m[1]),
  from: m[2],
}));
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('순위 변경 미리보기 순수성 가드', () => {
  it('tier-change.preview.ts 는 allocate 와 타입만 import 한다', () => {
    expect(imports.filter((i) => !i.typeOnly).map((i) => i.from)).toEqual(['../stock-allocation/allocate']);
    expect(imports.map((i) => i.from).sort()).toEqual([
      '../stock-allocation/allocate',
      '../stock-allocation/allocate',
      '../stock-allocation/allocation-inputs.reader',
    ]);
  });

  it('예약에서 온 값을 읽지 않는다', () => {
    expect(code).not.toMatch(/requestedAt|requested_at|stateReason|state_reason/);
  });
});
