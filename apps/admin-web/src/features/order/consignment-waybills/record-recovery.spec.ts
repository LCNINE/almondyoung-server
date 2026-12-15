import {
  loadPendingRecords,
  parsePendingRecord,
  recordStorageKey,
  type PendingRecord,
} from './record-recovery';

const HOLDER = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const ATTEMPT = '33333333-3333-4333-8333-333333333333';

const handover: PendingRecord = {
  body: {
    kind: 'handover',
    request: {
      holderId: HOLDER,
      dispatchAttemptIds: [ATTEMPT],
      method: 'excel',
    },
  },
  idempotencyKey: KEY,
  label: '복사한 번호',
  at: 1_700_000_000_000,
};

function memoryStorage(entries: Record<string, string>): Storage {
  const keys = Object.keys(entries);
  return {
    length: keys.length,
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => entries[k] ?? null,
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
  };
}

describe('결과 모름 기록 보관', () => {
  it('저장한 키·본문·문구를 그대로 되읽는다', () => {
    expect(parsePendingRecord(JSON.stringify(handover), HOLDER)).toEqual(
      handover
    );
  });

  it('다른 화주·모르는 수단·형식이 틀린 id·키는 버린다', () => {
    const variants = [
      {
        ...handover,
        body: {
          ...handover.body,
          request: { ...handover.body.request, holderId: 'x' },
        },
      },
      {
        ...handover,
        body: {
          ...handover.body,
          request: { ...handover.body.request, method: 'fax' },
        },
      },
      {
        ...handover,
        body: {
          kind: 'handover',
          request: {
            holderId: HOLDER,
            dispatchAttemptIds: ['nope'],
            method: 'excel',
          },
        },
      },
      { ...handover, idempotencyKey: 'not-a-uuid' },
      { ...handover, body: { kind: 'other', request: handover.body.request } },
    ];
    for (const v of variants) {
      expect(parsePendingRecord(JSON.stringify(v), HOLDER)).toBeNull();
    }
    expect(parsePendingRecord('{', HOLDER)).toBeNull();
    expect(parsePendingRecord(null, HOLDER)).toBeNull();
  });

  it('이 화주의 기록만 기록 종류별로 모으고, 읽을 수 없는 값은 센다', () => {
    const storage = memoryStorage({
      [recordStorageKey(HOLDER, 'handover')]: JSON.stringify(handover),
      [recordStorageKey(HOLDER, 'revocation:s')]: 'garbage',
      [recordStorageKey('other-holder', 'handover')]: JSON.stringify(handover),
      unrelated: 'x',
    });
    expect(loadPendingRecords(storage, HOLDER)).toEqual({
      records: { handover },
      unreadable: 1,
    });
  });
});
