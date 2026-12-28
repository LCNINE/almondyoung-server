'use client';

import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import type { StartDraft } from '../lib/use-start-draft';
import { EditorCard, RequiredMark } from './editor-card';

const FIELD_ID = 'start-name';
const PAUSE_MS = 1000;
const LEAVE_FIELD_MS = 200;

type Props = {
  start: StartDraft;
  name: string;
  onNameChange: (name: string) => void;
  onBack: () => void;
};

export function StartName({ start, name, onNameChange, onBack }: Props) {
  const { status, error } = start.creating;
  const latest = useRef({ name, openWith: start.openWith });
  const isComposing = useRef(false);
  const pauseAfterComposing = useRef(PAUSE_MS);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isBlank = name.trim() === '';

  useEffect(() => {
    latest.current.openWith = start.openWith;
  });

  useEffect(() => () => clearTimeout(waiting.current), []);

  function readSeed() {
    return { name: latest.current.name, skus: [], values: [] };
  }

  function openAfter(ms: number) {
    clearTimeout(waiting.current);
    waiting.current = setTimeout(() => {
      if (!isComposing.current && latest.current.name.trim()) {
        latest.current.openWith(readSeed);
      }
    }, ms);
  }

  function hold() {
    clearTimeout(waiting.current);
    start.hold();
  }

  function write(value: string) {
    latest.current.name = value;
    onNameChange(value);
    hold();
    start.keep(readSeed());

    if (value.trim()) {
      start.createOnce();
    }

    if (!isComposing.current) {
      openAfter(PAUSE_MS);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') {
      return;
    }

    if (event.nativeEvent.isComposing) {
      pauseAfterComposing.current = 0;

      return;
    }

    event.preventDefault();
    openAfter(0);
  }

  return (
    <EditorCard title="재고 없이 새로 쓰기">
      <div className="flex flex-col gap-2">
        <Label htmlFor={FIELD_ID} className="gap-0">
          상품명
          <RequiredMark />
        </Label>
        <Input
          id={FIELD_ID}
          autoFocus
          autoComplete="off"
          aria-describedby={`${FIELD_ID}-hint`}
          value={name}
          onChange={(event) => write(event.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            isComposing.current = true;
            pauseAfterComposing.current = PAUSE_MS;
            hold();
          }}
          onCompositionEnd={() => {
            isComposing.current = false;
            openAfter(pauseAfterComposing.current);
          }}
          onBlur={() => {
            if (!isComposing.current) {
              openAfter(LEAVE_FIELD_MS);
            } else if (pauseAfterComposing.current > 0) {
              pauseAfterComposing.current = LEAVE_FIELD_MS;
            }
          }}
        />
        <div
          id={`${FIELD_ID}-hint`}
          className="flex items-center gap-1.5 text-sm text-gray-500"
        >
          {status === 'running' && <Spinner size="sm" />}
          상품명을 쓰고 Enter를 누르면 나머지를 이어서 쓸 수 있어요.
        </div>
      </div>
      {error && (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm">
          <p className="text-destructive">{error}</p>
          <p>쓴 내용은 그대로 있어요.</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBlank}
            onClick={() => {
              start.create();
              openAfter(0);
            }}
          >
            다시 시도
          </Button>
        </div>
      )}
      {(isBlank || status === 'failed') && !start.isLocked && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={onBack}
        >
          뒤로
        </Button>
      )}
    </EditorCard>
  );
}
