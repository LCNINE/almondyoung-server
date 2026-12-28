import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import { useStockEvent, useUpdateStockEvent } from '@/lib/services/inventory';
import type { StockEventDetailDto } from '@/lib/types/dto/inventory';
import {
  editableFields,
  editChanges,
  editErrorText,
  isStored,
  keepFields,
  rebaseDraft,
  reloadedText,
  storedText,
  type EditDraft,
  type EditField,
} from '../utils/event-edit';
import { StockError } from '../utils/stock-write';
import { useStockSave } from './use-stock-save';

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
  const [typed, setTyped] = useState<EditDraft>({});
  const [overlaps, setOverlaps] = useState<EditField[]>([]);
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

  const { can } = usePermissionCheck();
  const rights = {
    operate: can(['inventory.stock.operate']),
    adjust: can(['inventory.stock.adjust']),
    cost: can(['inventory.cost.read']),
    supplier: can(['inventory.master.read']),
  };
  const editable = event && editableFields(event, rights);
  const draft = editable ? keepFields(typed, (field) => editable[field]) : {};

  // 새로 불러오는 사이 권한이 바뀔 수 있다
  const latest = useRef({ event, typed, rights });
  latest.current = { event, typed, rights };

  const change = (next: EditDraft) =>
    setTyped((prev) => ({ ...prev, ...next }));

  const storedHint = (field: EditField) => {
    const text = draft[field];

    return event &&
      text !== undefined &&
      overlaps.includes(field) &&
      !isStored(event, field, text)
      ? storedText(event, field)
      : null;
  };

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

    const { event: before, typed, rights } = latest.current;
    const next = rebaseDraft(before ?? fresh.data, fresh.data, typed, rights);

    setEvent(fresh.data);
    setTyped(next.draft);
    setOverlaps((prev) => [...prev, ...next.overlaps]);
    setError('');
    setConflict(false);
    setNotice(reloadedText(next.dropped));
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

  const save = (doneText: string) => {
    if (!event || busy || reloading) return;

    const changes = editChanges(event, draft);

    if (Object.keys(changes).length === 0) {
      onClose();

      return;
    }

    send(
      () =>
        update.mutateAsync({
          eventId,
          lastEditId: event.lastEditId,
          seenMemo: event.memo,
          seenNoteStatus: event.noteStatus,
          ...changes,
        }),
      doneText
    );
  };

  return {
    event,
    draft,
    editable,
    change,
    storedHint,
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
