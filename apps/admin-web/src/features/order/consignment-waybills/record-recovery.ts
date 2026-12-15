import type {
  ConsignmentHandoverMethod,
  RecordConsignmentHandoverRequest,
  RecordConsignmentRevocationRequest,
} from '@/lib/api/domains/orders/carrier-tracking.client';

/**
 * 결과를 모르는 위탁 전달 기록. 보내기 전에 sessionStorage 에 두고 결과가 정해지면 지운다 —
 * 새로고침 뒤에도 같은 키·같은 본문으로 다시 보내 한 번만 남게 한다. 본문은 출고·상자 id 와 수단뿐이다.
 */
export type RecordBody =
  | { kind: 'handover'; request: RecordConsignmentHandoverRequest }
  | { kind: 'revocation'; request: RecordConsignmentRevocationRequest };

export interface PendingRecord {
  body: RecordBody;
  idempotencyKey: string;
  label: string;
  at: number;
}

const PREFIX = 'consignment-record-outcome:';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const METHODS: readonly ConsignmentHandoverMethod[] = [
  'excel',
  'messenger',
  'email',
  'phone',
  'other',
];
const MAX_IDS = 100;

export function recordStorageKey(holderId: string, recordKey: string): string {
  return `${PREFIX}${holderId}:${recordKey}`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const idList = (value: unknown): string[] | null =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= MAX_IDS &&
  value.every((id) => typeof id === 'string' && UUID.test(id))
    ? value.map(String)
    : null;

const methodOf = (value: unknown): ConsignmentHandoverMethod | null =>
  METHODS.find((m) => m === value) ?? null;

function bodyOf(value: unknown, holderId: string): RecordBody | null {
  if (!isObject(value) || !isObject(value.request)) return null;
  const request = value.request;
  const method = methodOf(request.method);
  if (request.holderId !== holderId || method === null) return null;

  if (value.kind === 'handover') {
    const dispatchAttemptIds = idList(request.dispatchAttemptIds);
    return dispatchAttemptIds
      ? { kind: 'handover', request: { holderId, dispatchAttemptIds, method } }
      : null;
  }

  if (value.kind === 'revocation') {
    const shipmentIds = idList(request.shipmentIds);
    return shipmentIds
      ? { kind: 'revocation', request: { holderId, shipmentIds, method } }
      : null;
  }

  return null;
}

/** 저장된 값이 이 화주의 기록 모양이 아니면 null — 손댄 값으로 엉뚱한 기록을 보내지 않는다 */
export function parsePendingRecord(
  raw: string | null,
  holderId: string
): PendingRecord | null {
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value)) return null;

    const body = bodyOf(value.body, holderId);
    const { idempotencyKey, label, at } = value;
    if (
      body === null ||
      typeof idempotencyKey !== 'string' ||
      !UUID.test(idempotencyKey) ||
      typeof label !== 'string' ||
      typeof at !== 'number' ||
      !Number.isSafeInteger(at) ||
      at < 0
    )
      return null;

    return { body, idempotencyKey, label, at };
  } catch {
    return null;
  }
}

/** 이 화주로 남아 있는 결과 모름 기록. 읽을 수 없는 값은 따로 센다 */
export function loadPendingRecords(
  storage: Storage,
  holderId: string
): { records: Record<string, PendingRecord>; unreadable: number } {
  const prefix = recordStorageKey(holderId, '');
  const records: Record<string, PendingRecord> = {};
  let unreadable = 0;

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;

    const record = parsePendingRecord(storage.getItem(key), holderId);
    if (record) records[key.slice(prefix.length)] = record;
    else unreadable += 1;
  }

  return { records, unreadable };
}
