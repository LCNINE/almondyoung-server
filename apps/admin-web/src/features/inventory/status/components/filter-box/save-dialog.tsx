'use client';

import { useState } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { cn } from '@/lib/utils/ui';

export function SaveDialog({
  names,
  onSave,
  onClose,
}: {
  names: string[];
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const name = text.trim();

  const submit = () => {
    if (!name) return setError('조건 이름을 넣어 주세요');
    if (names.includes(name)) return setConfirming(true);

    onSave(name);
  };

  if (confirming) {
    return (
      <ListDialog
        title="같은 이름의 조건이 있어요"
        className="sm:max-w-[420px]"
        onClose={() => setConfirming(false)}
        footer={
          <>
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              onClick={() => onSave(name)}
            >
              덮어쓰기
            </button>
            <button
              type="button"
              className={LIST_BUTTON}
              autoFocus
              onClick={() => setConfirming(false)}
            >
              취소
            </button>
          </>
        }
      >
        <p className="py-4 text-center text-[13px]">
          &apos;{name}&apos; 조건을 지금 검색조건으로 덮어쓸까요?
        </p>
      </ListDialog>
    );
  }

  return (
    <ListDialog
      title="검색조건저장"
      className="sm:max-w-[420px]"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            onClick={submit}
          >
            저장
          </button>
          <button type="button" className={LIST_BUTTON} onClick={onClose}>
            취소
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-1.5 px-1 py-4 text-[13px]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="flex items-center gap-2">
          <b>조건 이름</b>
          <input
            className={cn(LIST_INPUT, 'h-7 flex-1')}
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError('');
            }}
          />
        </label>
        {error && (
          <p role="alert" className="text-[#c20000]">
            {error}
          </p>
        )}
      </form>
    </ListDialog>
  );
}
