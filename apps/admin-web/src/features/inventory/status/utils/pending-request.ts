import { useSyncExternalStore } from 'react';
import { maybeApplied, ResultUnknownError, StockError } from './stock-write';

export type Pending<R> = { request: R; sending: boolean; unsure: boolean };

export function createPendingRequest<R>({
  windowName,
  textOf,
  keepUnsure = false,
  isUnsure = maybeApplied,
}: {
  windowName: string;
  textOf: (pending: Pending<R>) => string;
  keepUnsure?: boolean;
  isUnsure?: (err: unknown, wasUnsure: boolean) => boolean;
}) {
  let pending: Pending<R> | null = null;
  const listeners = new Set<() => void>();
  const askBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();

  const set = (next: Pending<R> | null) => {
    pending = next;

    if (next) {
      window.addEventListener('beforeunload', askBeforeLeaving);
    } else {
      window.removeEventListener('beforeunload', askBeforeLeaving);
    }

    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const get = () => pending;

  const usePending = () => useSyncExternalStore(subscribe, get, () => null);

  const send = async <T>(
    request: R,
    post: (request: R) => Promise<T>
  ): Promise<T> => {
    if (pending && (pending.sending || pending.request !== request)) {
      throw new StockError(textOf(pending));
    }

    const unsure = pending?.unsure ?? false;

    set({ request, sending: true, unsure });

    let result: T;

    try {
      result = await post(request);
    } catch (err) {
      if (isUnsure(err, unsure)) {
        set({ request, sending: false, unsure: true });

        throw new ResultUnknownError(windowName);
      }

      set(
        unsure && keepUnsure ? { request, sending: false, unsure: true } : null
      );

      throw err;
    }

    set(null);

    return result;
  };

  return { get, usePending, send };
}
