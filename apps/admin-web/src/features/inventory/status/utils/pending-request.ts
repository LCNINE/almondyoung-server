import { useSyncExternalStore } from 'react';
import { maybeApplied, ResultUnknownError, StockError } from './stock-write';

export type Pending<R> = { request: R; sending: boolean; unsure: boolean };

/** 결과가 정해지지 않은 요청을 탭 밖에 남겨 두는 곳. */
export interface PendingStorage<R> {
  /** 바뀐 것이 없으면 같은 배열과 같은 요청 객체를 돌려준다. */
  read: () => Pending<R>[];
  save: (request: R) => void;
  remove: (request: R) => void;
  /** 다른 탭이 바꾸면 부른다. `isRemoved` 는 그 요청을 다른 탭이 끝냈는지 답한다. */
  watch: (changed: (isRemoved: (request: R) => boolean) => void) => void;
}

export function createPendingRequest<R>({
  windowName,
  textOf,
  keepUnsure = false,
  isUnsure = maybeApplied,
  storage,
}: {
  windowName: string;
  textOf: (pending: Pending<R>) => string;
  keepUnsure?: boolean;
  isUnsure?: (err: unknown, wasUnsure: boolean) => boolean;
  storage?: PendingStorage<R>;
}) {
  let pending: Pending<R> | null = null;
  const listeners = new Set<() => void>();
  const askBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();

  const notify = () => listeners.forEach((listener) => listener());

  const set = (next: Pending<R> | null) => {
    pending = next;

    if (next) {
      window.addEventListener('beforeunload', askBeforeLeaving);
    } else {
      window.removeEventListener('beforeunload', askBeforeLeaving);
    }

    notify();
  };

  storage?.watch((isRemoved) => {
    if (pending && !pending.sending && isRemoved(pending.request)) {
      set(null);
    } else {
      notify();
    }
  });

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const get = (): Pending<R> | null => pending ?? storage?.read()[0] ?? null;

  const all = (): Pending<R>[] => [
    ...(pending ? [pending] : []),
    ...(storage?.read() ?? []),
  ];

  const usePending = () => useSyncExternalStore(subscribe, get, () => null);

  const send = async <T>(
    request: R,
    post: (request: R) => Promise<T>
  ): Promise<T> => {
    const current = get();

    if (current && (current.sending || current.request !== request)) {
      throw new StockError(textOf(current));
    }

    const unsure = current?.unsure ?? false;

    storage?.save(request);
    set({ request, sending: true, unsure });

    let result: T;

    try {
      result = await post(request);
    } catch (err) {
      if (isUnsure(err, unsure)) {
        set({ request, sending: false, unsure: true });

        throw new ResultUnknownError(windowName);
      }

      if (unsure && keepUnsure) {
        set({ request, sending: false, unsure: true });
      } else {
        storage?.remove(request);
        set(null);
      }

      throw err;
    }

    storage?.remove(request);
    set(null);

    return result;
  };

  /** 다시 보낼 수 없게 된 요청을 결과를 모르는 채로 치운다. */
  const dismiss = (request: R) => {
    if (pending?.sending) return;

    storage?.remove(request);
    set(null);
  };

  return { get, all, usePending, send, dismiss };
}
