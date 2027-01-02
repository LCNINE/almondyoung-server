import type { PendingWorkPath } from './pendingWork';
import {
  parsePreparationRejection,
  readRequiredPermissions,
  type PreparationRejection,
} from '../data/httpClient';
export type OperationStatus =
  'queued' | 'sending' | 'uncertain' | 'confirmed' | 'rejected';
export interface OperationInput {
  id: string;
  scope: string;
  resource: string;
  method: string;
  path: string;
  bodyJson: string;
  createdAt: number;
  /** 화면이 남긴 표시 이름(상품·수량) — 본문에는 id 만 있다 */
  summary?: string;
  /** 같은 경로를 여러 화면이 쓸 때 그 작업을 한 화면 */
  screen?: PendingWorkPath;
}
export interface StoredOperation extends OperationInput {
  ownerId?: string;
  leaseExpiresAt?: number;
  status: OperationStatus;
  attempts: number;
  result?: unknown;
  errorCode?: string;
  errorStatus?: number;
  preparation?: PreparationRejection;
  requiredPermissions?: string[];
  rejectionRecorded?: true;
  scannedSkuName?: string;
  serverMessage?: string;
}
/** 이만큼 지난 작업은 다시 보내지 않고, 관리자와 처리 내역을 확인하게 한다 */
const RESEND_LIMIT_MS = 29 * 86_400_000;

export const isTooOldToResend = (
  { createdAt }: Pick<OperationInput, 'createdAt'>,
  now: number
) => now - createdAt >= RESEND_LIMIT_MS;

const unresolved = (o: StoredOperation) =>
  !['confirmed', 'rejected'].includes(o.status);

export class WorkBlockedError extends Error {
  constructor() {
    super('처리 여부를 먼저 확인해 주세요.');
  }
}
export function createOperationStore(name = 'almondwms-work-v2') {
  let opening: Promise<IDBDatabase> | undefined;
  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('operations', { keyPath: 'id' });
        req.result.createObjectStore('drafts', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((error) => {
      opening = undefined;
      throw error;
    }));
  async function transaction<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, done: (value: T) => void) => void
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('operations', mode);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(failure ?? tx.error);
      tx.onabort = () => reject(failure ?? tx.error);
      try {
        action(tx.objectStore('operations'), (value) => {
          result = value;
        });
      } catch (error) {
        failure = error;
        tx.abort();
      }
    });
  }
  async function begin(input: OperationInput): Promise<StoredOperation> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('operations', 'readwrite');
      const store = tx.objectStore('operations');
      let result: StoredOperation;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error);
      tx.onerror = () => reject(failure ?? tx.error);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = req.result as StoredOperation[];
        const previous = all.find((o) => o.id === input.id);
        if (previous) {
          if (
            previous.scope !== input.scope ||
            previous.path !== input.path ||
            previous.method !== input.method ||
            previous.bodyJson !== input.bodyJson
          ) {
            failure = new WorkBlockedError();
            tx.abort();
            return;
          }
          result = previous;
          return;
        }
        if (
          all.some(
            (o) =>
              o.scope === input.scope &&
              o.resource === input.resource &&
              unresolved(o)
          )
        ) {
          failure = new WorkBlockedError();
          tx.abort();
          return;
        }
        result = { ...input, status: 'queued', attempts: 0 };
        store.add(result);
      };
    });
  }
  const get = (id: string) =>
    transaction<StoredOperation | null>('readonly', (s, done) => {
      const r = s.get(id);
      r.onsuccess = () => done(r.result ?? null);
    });
  const pending = (scope: string) =>
    transaction<StoredOperation[]>('readonly', (s, done) => {
      const r = s.getAll();
      r.onsuccess = () =>
        done(
          (r.result as StoredOperation[])
            .filter((o) => o.scope === scope && unresolved(o))
            .sort((a, b) => a.createdAt - b.createdAt)
        );
    });
  const confirmedForResource = (scope: string, resource: string) =>
    transaction<StoredOperation[]>('readonly', (s, done) => {
      const r = s.getAll();
      r.onsuccess = () =>
        done(
          (r.result as StoredOperation[]).filter(
            (o) =>
              o.scope === scope &&
              o.resource === resource &&
              o.status === 'confirmed'
          )
        );
    });
  const finish = (
    id: string,
    status: OperationStatus,
    result?: unknown,
    errorCode?: string,
    ownership?: { scope: string; ownerId: string },
    preparation?: PreparationRejection,
    requiredPermissions?: readonly string[],
    errorStatus?: number,
    rejectionRecorded?: boolean,
    scannedSkuName?: string,
    serverMessage?: string
  ) =>
    transaction<void>('readwrite', (s, done) => {
      const r = s.get(id);
      r.onsuccess = () => {
        if (
          ownership &&
          (!r.result ||
            r.result.scope !== ownership.scope ||
            r.result.ownerId !== ownership.ownerId ||
            (r.result.leaseExpiresAt ?? 0) <= Date.now())
        ) {
          s.transaction.abort();
          return;
        }
        if (r.result && !['confirmed', 'rejected'].includes(r.result.status))
          s.put({
            ...r.result,
            status,
            result,
            errorCode,
            errorStatus,
            preparation:
              status === 'rejected' &&
              errorCode === 'SIMPLE_OUTBOUND_PLAN_INVALIDATED'
                ? parsePreparationRejection(preparation)
                : undefined,
            requiredPermissions: requiredPermissions?.length
              ? readRequiredPermissions(requiredPermissions)
              : undefined,
            rejectionRecorded:
              status === 'rejected' && rejectionRecorded ? true : undefined,
            scannedSkuName:
              status === 'rejected' && scannedSkuName
                ? scannedSkuName
                : undefined,
            serverMessage:
              status === 'rejected' && serverMessage
                ? serverMessage.slice(0, 500)
                : undefined,
            attempts: r.result.attempts + (status === 'sending' ? 1 : 0),
          });
        done();
      };
    });
  async function draft<T>(
    id: string,
    update?: (previous: T | undefined) => T
  ): Promise<T | undefined> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', update ? 'readwrite' : 'readonly');
      const store = tx.objectStore('drafts');
      let value: T | undefined;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      const request = store.get(id);
      request.onsuccess = () => {
        value = request.result?.value;
        if (update) {
          value = update(value);
          store.put({ id, value });
        }
      };
    });
  }
  const claim = (
    id: string,
    scope: string,
    ownerId: string,
    now = Date.now()
  ) =>
    transaction<boolean>('readwrite', (s, done) => {
      const r = s.get(id);
      r.onsuccess = () => {
        const op = r.result as StoredOperation | undefined;
        if (
          !op ||
          op.scope !== scope ||
          !unresolved(op) ||
          (op.ownerId !== ownerId && (op.leaseExpiresAt ?? 0) > now)
        ) {
          done(false);
          return;
        }
        s.put({ ...op, ownerId, leaseExpiresAt: now + 20000 });
        done(true);
      };
    });
  const release = (id: string, ownerId: string) =>
    transaction<void>('readwrite', (s, done) => {
      const r = s.get(id);
      r.onsuccess = () => {
        if (r.result?.ownerId === ownerId)
          s.put({ ...r.result, leaseExpiresAt: 0 });
        done();
      };
    });
  return {
    begin,
    get,
    pending,
    confirmedForResource,
    finish,
    draft,
    claim,
    release,
  };
}
export type OperationStore = ReturnType<typeof createOperationStore>;
