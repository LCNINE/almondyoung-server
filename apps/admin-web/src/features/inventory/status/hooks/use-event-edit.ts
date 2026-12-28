import { useState } from 'react';
import { toast } from 'sonner';
import { parseServerError } from '@/lib/api/server-error';
import { useStockEvent, useUpdateStockEvent } from '@/lib/services/inventory';
import type { StockEventDetailDto } from '@/lib/types/dto/inventory';
import { editErrorText, type EditChanges } from '../utils/event-edit';
import { StockError } from '../utils/stock-write';
import { useStockSave } from './use-stock-save';

const RELOADED =
  '새로 불러왔어요. 적어 둔 값은 그대로 두었으니 확인한 뒤 저장해 주세요';

export type EventEdit = ReturnType<typeof useEventEdit>;

/** 수정 창과 작업메모 창이 함께 쓰는 읽기와 저장 */
export function useEventEdit(
  eventId: string,
  label: string,
  onClose: () => void
) {
  const detail = useStockEvent(eventId);
  const update = useUpdateStockEvent();
  const { busy, error, setError, run, isOpen } = useStockSave(label);
  // 뒤에서 다시 읽은 값이 수정 번호를 바꾸면 남의 수정을 덮는다. 새로 불러오기를 눌러야 바꾼다
  const [event, setEvent] = useState<StockEventDetailDto | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState('');
  const [reloading, setReloading] = useState(false);

  if (
    !event &&
    detail.isSuccess &&
    detail.isFetchedAfterMount &&
    !detail.isFetching
  ) {
    setEvent(detail.data);
  }

  const reload = async () => {
    setReloading(true);
    setNotice('');

    const fresh = await detail.refetch();

    setReloading(false);

    if (!fresh.isSuccess) {
      setError('새로 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요');
      setConflict(true);

      return;
    }

    setEvent(fresh.data);
    setError('');
    setConflict(false);
    setNotice(RELOADED);
  };

  const send = (
    work: () => Promise<unknown>,
    doneText: string,
    errorText: (err: unknown) => string = editErrorText
  ) =>
    void run(async () => {
      setConflict(false);
      setNotice('');

      try {
        await work();
      } catch (err) {
        setConflict(parseServerError(err).status === 409);

        throw new StockError(errorText(err));
      }

      toast.success(doneText);

      if (isOpen()) onClose();
    });

  const save = (changes: EditChanges, doneText: string) => {
    if (!event || busy || reloading) return;

    if (Object.keys(changes).length === 0) {
      onClose();

      return;
    }

    send(
      () =>
        update.mutateAsync({
          eventId,
          lastEditId: event.lastEditId,
          ...changes,
        }),
      doneText
    );
  };

  return {
    event,
    loadError: event ? null : detail.error,
    retry: () => void detail.refetch(),
    busy: busy || reloading,
    error,
    conflict,
    notice,
    reload,
    send,
    save,
  };
}
