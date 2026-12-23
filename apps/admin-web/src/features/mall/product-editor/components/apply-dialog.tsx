'use client';

import type { ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { CONFLICT_TEXT, CONFLICT_TITLE } from '../lib/apply-refusals';
import type { Apply, ApplyStep } from '../lib/use-apply';
import type { EditorChange } from '../model/editor-diff';
import { OldValue } from './old-value';

export const UNLINKED_TEXT = '상품은 반영했지만 재고 연결을 저장하지 못했어요.';

type Props = {
  apply: Apply;
  hasHeldStock: boolean;
  onOpenLatest: () => void;
};

function ChangeList({ changes }: { changes: EditorChange[] }) {
  return (
    <ul
      aria-label="바뀐 내용"
      tabIndex={0}
      className="flex max-h-[45vh] flex-col divide-y overflow-y-auto rounded-md border"
    >
      {changes.map(({ label, before, after }, index) => (
        <li
          key={index}
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-3 py-2 text-sm"
        >
          <span className="font-medium break-words">{label}</span>
          <span className="break-words">
            {after ?? (before === null ? '바뀌었어요' : '없어져요')}
            {before !== null && <OldValue>{before}</OldValue>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function describe(step: ApplyStep, hasHeldStock: boolean) {
  switch (step.name) {
    case 'checking':
    case 'blocked':
      return {
        title: '바뀐 내용을 확인하고 있어요',
        text: '잠시만 기다려 주세요.',
      };
    case 'failed':
      return {
        title: '아직 반영하지 않았어요',
        text: '쇼핑몰은 그대로예요.',
      };
    case 'same':
      return {
        title: '바뀐 내용이 없어요',
        text: '쇼핑몰에 보이는 내용과 같아요.',
      };
    case 'unchecked':
      return {
        title: '바뀐 내용을 확인하지 못했어요',
        text: '무엇이 바뀌는지 알 수 없어서 반영하지 않았어요.',
      };
    case 'confirm':
      return {
        title:
          step.changes.length > 0
            ? `${step.changes.length}가지를 쇼핑몰에 반영할까요?`
            : '이대로 쇼핑몰에 반영할까요?',
        text: '반영하면 손님에게 바로 보여요.',
      };
    case 'conflict':
      return {
        title: CONFLICT_TITLE,
        text: `${CONFLICT_TEXT}${hasHeldStock ? ' 최신 내용을 열면 바꾼 재고 연결과 판매 방식은 사라져요.' : ''}`,
      };
    case 'unlinked':
      return {
        title: UNLINKED_TEXT,
        text: '바꾼 재고 연결과 판매 방식이 아직 쇼핑몰에 적용되지 않았어요.',
      };
    case 'superseded':
      return {
        title: '그 사이 다른 버전이 반영됐어요',
        text: '저장하지 못한 재고 연결과 판매 방식은 넣지 않았어요. 최신 내용을 열어 확인해 주세요.',
      };
    case 'refused':
      return {
        title: '적용하지 못한 값이 있어요',
        text: '상품은 반영했어요. 그 사이 다른 곳에서 바꾼 값은 그대로 뒀어요. 최신 내용을 열어 다시 고쳐 주세요.',
      };
  }
}

export function ApplyDialog({ apply, hasHeldStock, onOpenLatest }: Props) {
  const { step, busy, error } = apply;
  const { title, text } = describe(step, hasHeldStock);

  function action(label: string, onClick: () => void): ReactNode {
    return (
      <Button type="button" disabled={busy} onClick={onClick}>
        {busy && <Spinner size="sm" />}
        {label}
      </Button>
    );
  }

  return (
    <AlertDialog
      open={apply.open && step.name !== 'blocked'}
      onOpenChange={(open) => {
        if (!open) {
          apply.close();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>

        {step.name === 'checking' && <Spinner size="sm" />}
        {step.name === 'confirm' && step.changes.length > 0 && (
          <ChangeList changes={step.changes} />
        )}
        {step.name === 'refused' && (
          <ul
            aria-label="적용하지 못한 값"
            tabIndex={0}
            className="flex max-h-[45vh] flex-col divide-y overflow-y-auto rounded-md border"
          >
            {step.options.map(({ label, changes }, index) => (
              <li key={index} className="px-3 py-2 text-sm break-words">
                <p className="font-medium">{label}</p>
                {changes.map((change) => (
                  <div key={change.label} className="mt-1">
                    <p>{change.label}</p>
                    <p className="text-gray-600">지금 값: {change.before}</p>
                    <p className="text-gray-600">
                      적용하지 못한 값: {change.after}
                    </p>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )}
        {'notes' in step &&
          step.notes.map((note) => (
            <p key={note} className="text-sm text-gray-700">
              {note}
            </p>
          ))}

        {error && (
          <div role="alert" className="text-sm text-destructive">
            <p>{error.title}</p>
            {error.details.map((detail) => (
              <p key={detail}>{detail}</p>
            ))}
          </div>
        )}

        <AlertDialogFooter>
          {step.name !== 'refused' && (
            <AlertDialogCancel disabled={busy}>
              {step.name === 'confirm' ? '더 고치기' : '닫기'}
            </AlertDialogCancel>
          )}
          {step.name === 'confirm' && action('반영하기', apply.confirm)}
          {(step.name === 'conflict' || step.name === 'superseded') &&
            action('최신 내용 보기', onOpenLatest)}
          {step.name === 'refused' && action('최신 내용 보기', apply.close)}
          {step.name === 'unlinked' && action('다시 시도', apply.retryLinks)}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
