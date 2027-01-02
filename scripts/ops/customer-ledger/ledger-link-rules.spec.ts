import { parseLinksCsv, planLinks, SHARED_LIMIT, wrongVaultReason, type LedgerLink } from './ledger-link-rules';

const HEAD = 'customer_code,user_id';
const A = 'C-AAAAAAAAAAAA';
const B = 'C-BBBBBBBBBBBB';
const C = 'C-CCCCCCCCCCCC';
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const csv = (...rows: string[]) => [HEAD, ...rows].join('\n') + '\n';

describe('parseLinksCsv', () => {
  it('정상 줄을 읽는다', () => {
    expect(parseLinksCsv(csv(`${A},${U(1)}`))).toEqual([{ customerCode: A, userId: U(1) }]);
    expect(parseLinksCsv(`\uFEFF${HEAD}\r\n${A},${U(1)}\r\n${B},${U(2)}\r\n`)).toEqual([
      { customerCode: A, userId: U(1) },
      { customerCode: B, userId: U(2) },
    ]);
  });

  it('머리글만 있으면 빈 목록이다', () => {
    expect(parseLinksCsv(`${HEAD}\n`)).toEqual([]);
  });

  it('머리글이 다르면 거절한다', () => {
    expect(() => parseLinksCsv('customer_code,user_id,phone\n')).toThrow('머리글');
    expect(() => parseLinksCsv(`user_id,customer_code\n`)).toThrow('머리글');
    expect(() => parseLinksCsv('')).toThrow('머리글');
  });

  it('칸 수가 다르면 거절한다', () => {
    expect(() => parseLinksCsv(csv(`${A},${U(1)},01000000001`))).toThrow('2번째 줄');
    expect(() => parseLinksCsv(csv(`${A},${U(1)}`, A))).toThrow('3번째 줄');
  });

  it('고객 코드 모양이 아니면 거절한다', () => {
    expect(() => parseLinksCsv(csv(`C-abc,${U(1)}`))).toThrow('고객 코드');
    expect(() => parseLinksCsv(csv(`01000000001,${U(1)}`))).toThrow('2번째 줄');
  });

  it('회원 id 가 소문자 UUID 모양이 아니면 거절한다', () => {
    expect(() => parseLinksCsv(csv(`${A},01000000001`))).toThrow('2번째 줄');
    expect(() => parseLinksCsv(csv(`${A},${U(1)}`, `${B},`))).toThrow('3번째 줄');
    expect(() => parseLinksCsv(csv(`${A},${'ABCDEF00-0000-4000-8000-000000000001'}`))).toThrow('회원 id');
  });

  it('거절하는 말에 값을 싣지 않는다', () => {
    expect(() => parseLinksCsv(csv(`${A},01000000001`))).not.toThrow('01000000001');
  });

  it('회원 id 가 파일 안에서 겹치면 거절한다', () => {
    expect(() => parseLinksCsv(csv(`${A},${U(1)}`, `${B},${U(1)}`))).toThrow('겹친다');
    expect(() => parseLinksCsv(csv(`${A},${U(1)}`, `${B},${U(1)}`))).toThrow('3번째 줄');
  });

  it(`한 코드에 회원이 ${SHARED_LIMIT} 이상이면 거절한다`, () => {
    const rows = (count: number) => Array.from({ length: count }, (_, i) => `${A},${U(i + 1)}`);
    expect(parseLinksCsv(csv(...rows(3)))).toHaveLength(3);
    expect(() => parseLinksCsv(csv(...rows(4)))).toThrow('5번째 줄');
    // 다른 코드가 사이에 끼어도 센다.
    expect(() => parseLinksCsv(csv(`${A},${U(1)}`, `${B},${U(9)}`, `${A},${U(2)}`, `${A},${U(3)}`, `${A},${U(4)}`))).toThrow('6번째 줄');
  });
});

describe('planLinks', () => {
  const a1: LedgerLink = { customerCode: A, userId: U(1) };
  const b2: LedgerLink = { customerCode: B, userId: U(2) };
  const c3: LedgerLink = { customerCode: C, userId: U(3) };

  it('새 짝 · 그대로인 짝 · 코드가 바뀌는 짝으로 가른다', () => {
    const existing = new Map([
      [U(1), A],
      [U(2), 'C-ZZZZZZZZZZZZ'],
    ]);
    expect(planLinks([a1, b2, c3], existing)).toEqual({ fresh: [c3], same: 1, moved: [b2] });
  });

  it('올린 적이 없으면 전부 새 짝이다', () => {
    expect(planLinks([a1, b2], new Map())).toEqual({ fresh: [a1, b2], same: 0, moved: [] });
  });
});

describe('wrongVaultReason', () => {
  it('과거 줄에 있는 코드가 하나도 없으면 다른 대응표다 — 짝이 100 이상일 때만', () => {
    expect(wrongVaultReason({ links: 100, codesWithLines: 0, same: 0, moved: 0 })).toContain('과거 줄');
    expect(wrongVaultReason({ links: 99, codesWithLines: 0, same: 0, moved: 0 })).toBeNull();
    expect(wrongVaultReason({ links: 100, codesWithLines: 1, same: 0, moved: 0 })).toBeNull();
  });

  it('이미 올린 짝의 코드가 대부분 바뀌면 다른 대응표다', () => {
    expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 99, moved: 100 })).toContain('바뀐다');
    expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 400, moved: 5 })).toBeNull();
    expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 100, moved: 100 })).toBeNull();
    expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 0, moved: 99 })).toBeNull();
  });
});
