import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import {
  inventoryQueryKeys,
  skuStockSummaries,
} from '@/lib/services/inventory';
import { doneText as batchText, type BatchResult } from '../utils/batch';
import {
  ResultUnknownError,
  StockError,
  stockErrorText,
} from '../utils/stock-write';

export type Progress = { label: string; done: string[]; current: string };

export function useStockSave(label: string, action?: PermissionedAction) {
  const queryClient = useQueryClient();
  const { canRun } = usePermissionCheck();
  const allowed = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(true);
  const stale = useRef(false);
  const progress = useRef<Progress>({ label, done: [], current: '' });

  allowed.current = !action || canRun(action);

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
    if (!allowed.current) {
      throw new StockError('권한이 바뀌어 저장하지 않았어요');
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

  const report = (result: BatchResult, show: () => void) => {
    if (alive.current) {
      show();

      return;
    }

    const notes = [...result.failed, ...result.skipped].map(
      ({ name, reason }) => `${name}: ${reason}`
    );

    toast[result.failed.length > 0 ? 'error' : 'success'](
      `${progress.current.label}: ${[batchText(result), ...notes].join('. ')}`
    );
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
        void queryClient.invalidateQueries(skuStockSummaries);
      }
    }
  };

  return {
    busy,
    error,
    setError,
    run,
    complete,
    report,
    assertOpen,
    markStale,
    isOpen: () => alive.current,
    isRunning: () => running.current,
  };
}
