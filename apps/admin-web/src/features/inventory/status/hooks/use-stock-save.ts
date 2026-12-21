import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import {
  ResultUnknownError,
  StockError,
  stockErrorText,
} from '../utils/stock-write';

export type Progress = { label: string; done: string[]; current: string };

export function useStockSave(label: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(true);
  const stale = useRef(false);
  const progress = useRef<Progress>({ label, done: [], current: '' });

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
    };
  }, []);

  const doneText = () => {
    const { done } = progress.current;

    return done.length > 0 ? ` ${done.join(', ')} 저장했어요.` : '';
  };

  const assertOpen = () => {
    if (!alive.current) {
      throw new StockError('창이 닫혀 저장하지 않았어요');
    }
  };

  const markStale = () => {
    stale.current = true;
  };

  const complete = (show: () => void) => {
    if (alive.current) {
      show();
    } else {
      toast.success(`${progress.current.label}:${doneText()}`);
    }
  };

  const run = async (work: (progress: Progress) => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    stale.current = false;
    progress.current = { label, done: [], current: '' };
    setBusy(true);
    setError('');

    try {
      await work(progress.current);
    } catch (err) {
      if (!alive.current) {
        const { label, current } = progress.current;

        toast.error(
          `${label}:${doneText()} ${current && `${current}: `}${stockErrorText(err)}`
        );
      } else if (!(err instanceof ResultUnknownError)) {
        setError(stockErrorText(err));
      }
    } finally {
      running.current = false;
      setBusy(false);

      if (stale.current) {
        void queryClient.invalidateQueries({
          queryKey: inventoryQueryKeys.stocks,
        });
      }
    }
  };

  return {
    busy,
    error,
    setError,
    run,
    complete,
    assertOpen,
    markStale,
    isOpen: () => alive.current,
    isRunning: () => running.current,
  };
}
