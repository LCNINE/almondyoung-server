import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import { StockError, stockErrorText } from '../utils/stock-write';

export function useStockSave() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
    };
  }, []);

  const assertOpen = () => {
    if (!alive.current) {
      throw new StockError('창이 닫혀 나머지는 저장하지 않았어요');
    }
  };

  const run = async (work: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setBusy(true);
    setError('');

    try {
      await work();
    } catch (err) {
      const text = stockErrorText(err);

      if (alive.current) {
        setError(text);
      } else {
        toast.error(text);
      }
    } finally {
      running.current = false;
      setBusy(false);
      void queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.stocks,
      });
    }
  };

  return {
    busy,
    error,
    setError,
    run,
    assertOpen,
    isRunning: () => running.current,
  };
}
