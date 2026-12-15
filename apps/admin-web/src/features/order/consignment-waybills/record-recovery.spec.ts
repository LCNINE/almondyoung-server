import {
  HANDOVER_RECORD,
  loadPendingRecords,
  revocationRecord,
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
      [recordStorageKey(HOLDER, HANDOVER_RECORD)]: JSON.stringify(handover),
      [recordStorageKey(HOLDER, 'revocation:s')]: 'garbage',
      [recordStorageKey('other-holder', 'handover')]: JSON.stringify(handover),
      unrelated: 'x',
    });
    expect(loadPendingRecords(storage, HOLDER)).toEqual({
      records: { handover },
      unreadable: 1,
    });
  });

  it('보관 자리와 본문의 대상이 다르면 읽지 않는다 — 다른 상자로 보내지 않는다', () => {
    const boxA = '44444444-4444-4444-8444-444444444444';
    const boxB = '55555555-5555-4555-8555-555555555555';
    const revokeB: PendingRecord = {
      body: {
        kind: 'revocation',
        request: { holderId: HOLDER, shipmentIds: [boxB], method: 'phone' },
      },
      idempotencyKey: KEY,
      at: 1,
    };
    const storage = memoryStorage({
      [recordStorageKey(HOLDER, revocationRecord(boxA))]:
        JSON.stringify(revokeB),
      [recordStorageKey(HOLDER, revocationRecord(boxB))]:
        JSON.stringify(revokeB),
      [recordStorageKey(HOLDER, HANDOVER_RECORD)]: JSON.stringify(revokeB),
    });
    expect(loadPendingRecords(storage, HOLDER)).toEqual({
      records: { [revocationRecord(boxB)]: revokeB },
      unreadable: 2,
    });
  });
});
