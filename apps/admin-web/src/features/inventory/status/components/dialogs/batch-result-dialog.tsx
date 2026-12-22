'use client';

import { LIST_BUTTON_PRIMARY } from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { noteText, type BatchNote, type BatchResult } from '../../utils/batch';

const TOPIC = { 개: '개는', 건: '건은' };

function Notes({ head, notes }: { head: string; notes: BatchNote[] }) {
  if (notes.length === 0) return null;

  return (
    <div className="mt-3">
      <p className="font-bold">{head}</p>
      <ul className="mt-1 space-y-0.5">
        {notes.map((note, index) => (
          <li key={index}>{noteText(note)}</li>
        ))}
      </ul>
    </div>
  );
}

export function BatchResultDialog({
  title,
  doneText,
  result,
  unit = '개',
  onClose,
}: {
  title: string;
  doneText: string;
  result: BatchResult;
  unit?: '개' | '건';
  onClose: () => void;
}) {
  return (
    <ListDialog
      title={title}
      onClose={onClose}
      className="sm:max-w-[560px]"
      footer={
        <button type="button" className={LIST_BUTTON_PRIMARY} onClick={onClose}>
          닫기
        </button>
      }
    >
      <div className="px-1 py-2 text-[13px]">
        <p>{doneText}</p>
        <Notes
          head={`${result.failed.length}${TOPIC[unit]} 끝내지 못했어요`}
          notes={result.failed}
        />
        <Notes
          head={`${result.skipped.length}${TOPIC[unit]} 건너뛰었어요`}
          notes={result.skipped}
        />
      </div>
    </ListDialog>
  );
}
