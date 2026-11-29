import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * 재고 배정은 (수요, 순위, 재고)의 순수 함수다 (설계 «하면 실패인 것»).
 * 옛 구조는 «누가 먼저 잡았나»(예약 행의 요청 시각·해제 사유)를 순서에 썼고, 그래서 순번 역산·물려주기·가져오기 계획이 생겼다.
 * 이 가드는 그 길이 다시 열리지 않게 지킨다:
 *  - `allocate` 는 아무것도 import 하지 않고, 수요 줄에 예약에서 온 값이 없다.
 *  - 입력을 읽는 쿼리는 정렬하지 않고(순서는 `allocate` 만 정한다) 순번 장치를 읽지 않는다.
 *  - 이 폴더에서 DB 에 쓰는 것은 맞추기(`allocation-settler.ts`) 하나다 — 판정자는 고치지 않는다.
 *  - 목록 정렬 SQL(`allocation-order.sql.ts`)은 배정 경로가 쓰지 않는다 — 화면 순서일 뿐 배정을 정하지 않는다.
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
      expect.arrayContaining([
        'allocate.ts',
        'allocation-diff.ts',
        'allocation-inputs.reader.ts',
        'allocation-settler.ts',
        'allocation-locks.ts',
        'allocation-order.sql.ts',
      ]),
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

  it.each(['allocation-settler.ts', 'allocation-locks.ts'])('%s 는 정렬하지 않고 순번 장치를 읽지 않는다', (name) => {
    const code = codeOf(read(name));

    expect(code).not.toMatch(/order\s+by|\.orderBy\(/i);
    expect(code).not.toMatch(/requested_at|requestedAt|demand_requested_at|demandRequestedAt|short-pick/);
  });

  it('맞추기는 state_reason 을 쓰기만 하고 읽어 판단하지 않는다', () => {
    // 쓰기 자리(`stateReason,` 단축·`stateReason:` 키)에는 점 접근이 없다 — 읽으려면 행의 `.stateReason`·칼럼 `.stateReason` 이 필요하다
    expect(codeOf(read('allocation-settler.ts'))).not.toMatch(/\.stateReason\b|state_reason/);
    expect(codeOf(read('allocation-locks.ts'))).not.toMatch(/stateReason|state_reason/);
  });

  it('목록 정렬 SQL 은 이 폴더의 어느 파일도 import 하지 않는다 — 배정(allocate·입력 읽기·맞추기)이 그 순서를 쓰지 않는다', () => {
    const importers = productionFiles()
      .filter((name) => name !== 'allocation-order.sql.ts')
      .filter((name) => importsOf(read(name)).some((entry) => /allocation-order\.sql(\.ts)?$/.test(entry.from)));

    expect(importers).toEqual([]);
  });

  it('이 폴더의 스펙 아닌 파일 가운데 DB 에 쓰는 것은 맞추기 하나다', () => {
    const writers = productionFiles().filter((name) =>
      /\.insert\(|\.update\(|\.delete\(|\binsert\s+into\b|\bupdate\s+\w+\s+set\b|\bdelete\s+from\b/i.test(
        codeOf(read(name)),
      ),
    );

    expect(writers).toEqual(['allocation-settler.ts']);
  });
});
