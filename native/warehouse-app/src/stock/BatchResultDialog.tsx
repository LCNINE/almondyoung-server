import { StockWindow } from './StockWindow';
import type { BatchNote, BatchResult } from './batch';

function Notes({ head, notes }: { head: string; notes: BatchNote[] }) {
  if (!notes.length) {
    return null;
  }

  return (
    <div className="wtext">
      <div>{head}</div>
      {notes.map((note, i) => (
        <div key={`${note.name}-${i}`}>{`${note.name} · ${note.reason}`}</div>
      ))}
    </div>
  );
}

export function BatchResultDialog({
  title,
  doneText,
  result,
  onClose,
}: {
  title: string;
  doneText: string;
  result: BatchResult;
  onClose(): void;
}) {
  return (
    <StockWindow
      title={title}
      size="w1"
      onClose={onClose}
      footer={
        <button type="button" className="btn dark" autoFocus onClick={onClose}>
          닫기
        </button>
      }
    >
      <div className="wtext">{doneText}</div>
      <Notes
        head={`${result.failed.length}개는 못 했어요`}
        notes={result.failed}
      />
      <Notes
        head={`${result.skipped.length}개는 건너뛰었어요`}
        notes={result.skipped}
      />
    </StockWindow>
  );
}
