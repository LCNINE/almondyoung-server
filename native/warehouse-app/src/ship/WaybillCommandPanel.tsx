import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import { errorMessage } from '../core/data/errorMessage';
import { useScanner } from '../core/hardware/scan/useScanner';
import { isNotFound } from '../domains/outbound/inspection';
import { useStationWaybillCommand } from '../domains/outbound/mutations';
import type { VoiceWord } from './voice';

type Command = 'recall' | 'void';

const COPY: Record<Command, { label: string; done: string }> = {
  recall: { label: '송장번호 :', done: '발송취소 처리됨' },
  void: { label: '삭제할 송장번호 :', done: '송장삭제 처리됨' },
};

type Outcome =
  | { kind: 'waiting' }
  | { kind: 'done'; recipientMasked: string; trackingNo: string }
  | { kind: 'failed'; message: string };

export function WaybillCommandPanel({
  command,
  warehouseId,
  busy,
  onSay,
}: {
  command: Command;
  warehouseId: string;
  busy: MutableRefObject<boolean>;
  onSay: (word: VoiceWord, tone: 'success' | 'error') => void;
}) {
  const mutation = useStationWaybillCommand(command);
  const [input, setInput] = useState('');
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'waiting' });
  const copy = COPY[command];

  const submit = async (raw: string) => {
    const trackingNo = raw.trim();
    if (!trackingNo || busy.current) return;

    busy.current = true;
    setInput('');

    try {
      const result = await mutation.mutateAsync({
        trackingNo,
        warehouseId,
        idempotencyKey: crypto.randomUUID(),
      });
      setOutcome({ kind: 'done', ...result });
      onSay('취소', 'success');
    } catch (error) {
      setOutcome({ kind: 'failed', message: errorMessage(error, 'outbound') });
      onSay(isNotFound(error) ? '잘못된 송장' : '오류', 'error');
    } finally {
      busy.current = false;
    }
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;
  useScanner(
    useCallback(
      (event: { code: string }) => void submitRef.current(event.code),
      []
    )
  );

  return (
    <div className="flex flex-col gap-2.5">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(input);
        }}
      >
        <label className="flex items-center gap-2">
          <span className="text-[15px] font-semibold text-[#ff3b30]">
            {copy.label}
          </span>
          <input
            aria-label={copy.label}
            className="ship-field"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <button type="submit" className="ship-btn ship-btn-lg">
          확인
        </button>
      </form>
      <div
        role="status"
        aria-label="결과"
        className="flex flex-col gap-1 text-[15px]"
      >
        {outcome.kind === 'waiting' ? (
          <span className="font-semibold text-[#ff3b30]">대기중</span>
        ) : null}
        {outcome.kind === 'failed' ? (
          <span className="font-semibold text-[#ff3b30]">
            {outcome.message}
          </span>
        ) : null}
        {outcome.kind === 'done' ? (
          <>
            <span className="font-semibold text-[#ff3b30]">{copy.done}</span>
            <span>
              수령자: {outcome.recipientMasked} / 송장번호:{' '}
              <span className="text-[#0066cc]">{outcome.trackingNo}</span>
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}
