import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * 재고 배정은 (수요, 순위, 재고)의 순수 함수다 (설계 «하면 실패인 것»).
 * 옛 구조는 «누가 먼저 잡았나»(예약 행의 요청 시각·해제 사유)를 순서에 썼고, 그래서 순번 역산·물려주기·가져오기 계획이 생겼다.
 * 이 가드는 그 길이 다시 열리지 않게 지킨다:
 *  - `allocate` 는 아무것도 import 하지 않고, 수요 줄에 예약에서 온 값이 없다.
 *  - 입력을 읽는 쿼리는 정렬하지 않고(순서는 `allocate` 만 정한다) 순번 장치를 읽지 않는다.
 *  - 이 폴더는 DB 에 쓰지 않는다(1단계 — 판정자는 고치지 않는다).
 *
 * 알려진 한계: 파일 텍스트의 정규식 검사다 — 문자열 조립이나 다른 폴더를 거친 우회는 못 잡는다.
 */
const DIR = __dirname;
const read = (name: string) => readFileSync(join(DIR, name), 'utf8');
const importsOf = (source: string) =>
  [...source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)';/gms)].map((match) => ({
    typeOnly: Boolean(match[1]),
    from: match[2],
  }));
/** 주석을 뺀 본문 — 설명문에 적힌 낱말이 위반으로 잡히지 않게. */
const codeOf = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const productionFiles = () => readdirSync(DIR).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'));

describe('재고 배정 순수성 가드', () => {
  it('검사할 파일이 실제로 있다', () => {
    expect(productionFiles()).toEqual(
      expect.arrayContaining(['allocate.ts', 'allocation-diff.ts', 'allocation-inputs.reader.ts']),
    );
  });

  it('allocate.ts 는 아무것도 import 하지 않는다', () => {
    expect(importsOf(read('allocate.ts'))).toEqual([]);
  });

  it('allocation-diff.ts 는 allocate 와 타입만 import 한다', () => {
    const imports = importsOf(read('allocation-diff.ts'));

    expect(imports.filter((entry) => !entry.typeOnly).map((entry) => entry.from)).toEqual(['./allocate']);
    expect(imports.map((entry) => entry.from).sort()).toEqual(['./allocate', './allocation-inputs.reader']);
  });

  it('수요 줄의 타입과 배정 함수에 예약에서 온 값이 없다', () => {
    expect(codeOf(read('allocate.ts'))).not.toMatch(/reserv|requestedAt|requested_at|stateReason|state_reason/i);
  });

  it('입력을 읽는 쿼리는 정렬하지 않고 순번 장치를 읽지 않는다', () => {
    const code = codeOf(read('allocation-inputs.reader.ts'));

    expect(code).not.toMatch(/order\s+by/i);
    expect(code).not.toMatch(/requested_at|requestedAt|demand_requested_at|demandRequestedAt|short-pick|state_reason/);
  });

  // 2단계에서 «맞추기(settle)»가 들어오면 이 케이스를 «쓰는 파일은 settle 하나»로 바꾼다.
  it('이 폴더의 스펙 아닌 파일은 DB 에 쓰지 않는다(1단계)', () => {
    const writers = productionFiles().filter((name) =>
      /\.insert\(|\.update\(|\.delete\(|\binsert\s+into\b|\bupdate\s+\w+\s+set\b|\bdelete\s+from\b/i.test(
        codeOf(read(name)),
      ),
    );

    expect(writers).toEqual([]);
  });
});
