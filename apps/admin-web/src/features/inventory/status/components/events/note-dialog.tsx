'use client';

import { useState } from 'react';
import { LIST_TABLE } from '@/components/common/list-styles';
import { DialogTitle } from '@/components/ui/dialog';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { StockEventDetailDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { useEventEdit } from '../../hooks/use-event-edit';
import {
  editChanges,
  eventReason,
  noteProblem,
  type EditDraft,
} from '../../utils/event-edit';
import { occurredText } from '../../utils/event-row';
import {
  ACTION,
  ACTION_PRIMARY,
  EventWindow,
  FORM_TABLE,
  NoteRows,
  RED_NOTE,
  Row,
  SaveMessage,
} from './event-window';

const SECTION =
  'mt-[18px] mb-3.5 rounded-[3px] bg-[#f4f4f4] p-2 text-center text-[13px] font-bold';

export function NoteDialog({
  eventId,
  onClose,
}: {
  eventId: string;
  onClose: () => void;
}) {
  const { can } = usePermissionCheck();
  const edit = useEventEdit(eventId, '작업메모', onClose);
  const [draft, setDraft] = useState<EditDraft>({});
  const { event, busy } = edit;
  const denied = !can(['inventory.stock.operate']);
  const reason = event && eventReason(event);

  return (
    <EventWindow
      edit={edit}
      onClose={onClose}
      className="[&>[data-slot=dialog-close]]:top-[29px] [&>[data-slot=dialog-close]]:right-8 [&>[data-slot=dialog-close]]:text-white [&>[data-slot=dialog-close]]:hover:bg-transparent"
      title={
        <DialogTitle className="flex h-[42px] items-center justify-center bg-[#12305a] text-[14px] font-bold text-white">
          작업메모
        </DialogTitle>
      }
    >
      {event && (
        <form
          onSubmit={(e) => {
            e.preventDefault();

            if (denied || noteProblem(event, draft)) return;

            edit.save(editChanges(event, draft), '작업메모를 저장했어요');
          }}
        >
          <fieldset disabled={busy} className="min-w-0">
            <p className={RED_NOTE}>
              처리여부가 <b>처리완료</b>일 때만 작업메모 내역에 추가돼요.
            </p>
            <h3 className={SECTION}>현재작업</h3>
            <table className={FORM_TABLE}>
              <tbody>
                {reason && <Row label="사유">{reason}</Row>}
                <NoteRows
                  event={event}
                  draft={draft}
                  disabled={denied}
                  onChange={(change) => setDraft({ ...draft, ...change })}
                />
              </tbody>
            </table>
            <SaveMessage edit={edit} />
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="submit"
                className={ACTION_PRIMARY}
                disabled={denied || !!noteProblem(event, draft)}
              >
                확인
              </button>
              <button type="button" className={ACTION} onClick={onClose}>
                취소
              </button>
            </div>
          </fieldset>
          <h3 className={SECTION}>작업메모 내역</h3>
          <DoneNotes notes={event.notes} />
        </form>
      )}
    </EventWindow>
  );
}

function DoneNotes({ notes }: Pick<StockEventDetailDto, 'notes'>) {
  const operatorName = useOperatorNames(notes.map((note) => note.actorId));

  return (
    <table
      className={cn(
        LIST_TABLE,
        'table-fixed text-center text-[12.5px] [&_td]:h-11 [&_th]:h-8'
      )}
    >
      <thead>
        <tr>
          <th scope="col">작업메모</th>
          <th scope="col" className="w-[76px]">
            처리여부
          </th>
          <th scope="col" className="w-[110px]">
            처리한 사람
          </th>
          <th scope="col" className="w-[110px]">
            처리일자
          </th>
        </tr>
      </thead>
      <tbody>
        {notes.length === 0 && (
          <tr>
            <td colSpan={4} className="h-[150px]! text-[15px] text-[#777]">
              작업메모가 없어요
            </td>
          </tr>
        )}
        {notes.map(({ memo, actorId, createdAt }) => {
          const [day, time] = occurredText(createdAt).split(' ');

          return (
            <tr key={`${createdAt}:${memo}`}>
              <td className="break-words whitespace-pre-wrap">{memo}</td>
              <td>처리완료</td>
              <td>{operatorName(actorId) || '-'}</td>
              <td>
                {day}
                <br />
                {time}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
