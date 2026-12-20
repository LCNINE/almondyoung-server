import { ledgerQueryKeys } from './ledger-keys';

describe('ledgerQueryKeys', () => {
  it('묶음이 없으면 키에 null 을 넣는다 — undefined 가 든 키는 무효화가 조용히 안 먹는다', () => {
    const key = ledgerQueryKeys.run('gone-big', 'm', null);
    expect(key[key.length - 1]).toBeNull();
    expect(key).not.toContain(undefined);
  });

  it('0번 묶음과 묶음 없음은 다른 키다', () => {
    expect(ledgerQueryKeys.run('total-bins', 'm', 0)).not.toEqual(
      ledgerQueryKeys.run('total-bins', 'm', null)
    );
  });

  it('수 묶음과 글자 묶음은 다른 키다', () => {
    expect(ledgerQueryKeys.run('first-year', 'm', 2024)).not.toEqual(
      ledgerQueryKeys.run('first-year', 'm', '2024')
    );
  });

  it('같은 인자는 같은 키, 질문·단위·고객·기간이 다르면 다른 키다', () => {
    expect(ledgerQueryKeys.run('a', 'y', null)).toEqual(
      ledgerQueryKeys.run('a', 'y', null)
    );
    expect(ledgerQueryKeys.run('a', 'y', null)).not.toEqual(
      ledgerQueryKeys.run('a', 'q', null)
    );
    expect(ledgerQueryKeys.matched('a')).not.toEqual(
      ledgerQueryKeys.matched('b')
    );
    expect(ledgerQueryKeys.cell('C-A', '2026-01-01', 'y')).not.toEqual(
      ledgerQueryKeys.cell('C-A', '2026-01-01', 'm')
    );
  });
});
