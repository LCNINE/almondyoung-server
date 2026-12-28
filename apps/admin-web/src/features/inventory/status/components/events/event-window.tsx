'use client';

import { useRef, type ReactNode } from 'react';
import { LIST_SMALL } from '@/components/common/list-styles';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import type {
  StockEventDetailDto,
  StockEventNoteStatus,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import type { EventEdit } from '../../hooks/use-event-edit';
import {
  editValues,
  noteProblem,
  type EditDraft,
} from '../../utils/event-edit';
import { Select } from '../filter-box';
import { LoadError } from '../load-error';

export const FIELD =
  'h-7 w-[140px] rounded-[2px] border border-[#bbb] bg-white px-2.5 text-[13px] disabled:bg-[#eee] disabled:text-[#555]';
export const FORM_TABLE =
  'w-full border-collapse border-t-2 border-t-[#1f6a9c]';
export const RED_NOTE =
  'mt-1.5 mb-3.5 border border-[#e6c3c3] bg-[#f4dede] px-4 py-3 text-[#8f2b2b]';
export const ACTION =
  'h-[34px] rounded-[3px] border border-[#ccc] bg-white px-3.5 disabled:cursor-not-allowed disabled:opacity-45';
export const ACTION_PRIMARY = cn(
  ACTION,
  'border-[#0f4f94] bg-[#0f4f94] text-white'
);

const NOTE_STATUSES: { value: StockEventNoteStatus; label: string }[] = [
  { value: 'none', label: '미지정' },
  { value: 'in_progress', label: '처리중' },
  { value: 'done', label: '처리완료' },
];

export function EventWindow({
  className,
  title,
  edit,
  onClose,
  children,
}: {
  className?: string;
  title: ReactNode;
  edit: EventEdit;
  onClose: () => void;
  children: ReactNode;
}) {
  const opener = useRef(document.activeElement);

  return (
    <Dialog open onOpenChange={(open) => !open && !edit.busy && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          'top-[4%] block max-h-[92%] w-[calc(100%-24px)] max-w-[620px] translate-y-0 overflow-auto rounded-none border-0 px-5 pt-4 pb-[22px] text-[13px] leading-[1.45] text-[#222] sm:max-w-[620px]',
          className
        )}
        onCloseAutoFocus={() => {
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
      >
        {title}
        {edit.loadError && (
          <LoadError
            title="기록을 불러오지 못했어요"
            error={edit.loadError}
            onRetry={edit.retry}
          />
        )}
        {!edit.event && !edit.loadError && <p>불러오는 중이에요</p>}
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Row({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <tr className="border-b border-[#ddd]">
      <th
        scope="row"
        className="w-[135px] border-r border-[#ccc] bg-[#f5f5f5] px-5 py-2 text-left"
      >
        {label}
      </th>
      <td className="py-1 pr-[5px] pl-5">{children}</td>
    </tr>
  );
}

export function Hint({
  error,
  children,
}: {
  error?: string | null;
  children?: ReactNode;
}) {
  return (
    <p
      aria-live="polite"
      className={cn(
        'mt-1 mb-0.5 empty:m-0',
        error ? 'text-[#b42318]' : 'text-[#666]'
      )}
    >
      {error || children}
    </p>
  );
}

export function NoteRows({
  event,
  draft,
  disabled,
  onChange,
}: {
  event: StockEventDetailDto;
  draft: EditDraft;
  disabled: boolean;
  onChange: (change: EditDraft) => void;
}) {
  const { noteStatus, memo } = editValues(event, draft);

  return (
    <>
      <Row label="처리여부">
        <Select
          label="처리여부"
          className={FIELD}
          value={noteStatus}
          disabled={disabled}
          options={NOTE_STATUSES}
          onChange={(next) => onChange({ noteStatus: next })}
        />
      </Row>
      <Row label="작업메모">
        <textarea
          className={cn(FIELD, 'block h-[76px] w-full resize-y py-2')}
          aria-label="작업메모"
          maxLength={255}
          value={memo}
          disabled={disabled}
          onChange={(e) => onChange({ memo: e.target.value })}
        />
        <Hint error={noteProblem(event, draft)} />
      </Row>
    </>
  );
}

/** 저장하지 못한 까닭과, 남이 먼저 고쳤을 때 새로 불러오는 길 */
export function SaveMessage({
  edit: { error, conflict, notice, reload },
}: {
  edit: EventEdit;
}) {
  return (
    <>
      {error && (
        <p
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-2 text-[#b42318]"
        >
          {error}
          {conflict && (
            <button
              type="button"
              className={cn(LIST_SMALL, 'text-[12px] text-[#222]')}
              onClick={() => void reload()}
            >
              새로 불러오기
            </button>
          )}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 font-bold">
          {notice}
        </p>
      )}
    </>
  );
}
