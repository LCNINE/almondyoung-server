'use client';

import { useState, type ReactNode } from 'react';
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
import type { HeldChoice } from '../lib/save-plan';
import type { Apply, ApplyStep, ChangedOption } from '../lib/use-apply';
import type { EditorChange } from '../model/editor-diff';
import { OldValue } from './old-value';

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

type Choices = ReadonlyMap<string, HeldChoice>;

const NO_CHOICES: Choices = new Map();

const SIDES = [
  { choice: 'current', name: '지금 값', field: 'before' },
  { choice: 'mine', name: '내가 고른 값', field: 'after' },
] as const;

function ChangedOptions({
  options,
  choices,
  disabled,
  onChoose,
}: {
  options: ChangedOption[];
  choices: Choices;
  disabled: boolean;
  onChoose: (variantId: string, choice: HeldChoice) => void;
}) {
  return (
    <ul
      aria-label="적용하지 못한 값"
      className="flex max-h-[45vh] flex-col divide-y overflow-y-auto rounded-md border"
    >
      {options.map(({ variantId, label, changes }) => (
        <li key={variantId} className="px-3 py-2 text-sm break-words">
          <fieldset disabled={disabled} className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">{label}</legend>
            {SIDES.map(({ choice, name, field }) => (
              <label key={choice} className="flex items-start gap-2">
                <input
                  type="radio"
                  name={`held-${variantId}`}
                  className="mt-0.5 size-4 shrink-0 accent-[#1c84c6]"
                  checked={choices.get(variantId) === choice}
                  onChange={() => onChoose(variantId, choice)}
                />
                <span className="min-w-0">
                  {name}
                  {changes.map((change) => (
                    <span key={change.label} className="block text-gray-600">
                      {change.label}: {change[field]}
                    </span>
                  ))}
                </span>
              </label>
            ))}
          </fieldset>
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
    case 'changed':
      return {
        title: '그 사이 다른 곳에서 바뀐 값이 있어서 반영하지 않았어요',
        text: '쇼핑몰은 그대로예요. 고친 값도 화면에 남아 있어요. 옵션마다 쓸 값을 골라 주세요.',
      };
    case 'replaced':
      return {
        title: '반영된 뒤 다른 버전으로 바뀌었어요',
        text: '바뀐 버전을 덮어쓰지 않으려고 다시 반영하지 않았어요. 고친 내용은 이 화면에 남아 있어요. 최신 내용을 열면 사라져요.',
      };
    case 'deleted':
      return {
        title: '반영하려던 내용이 삭제됐어요',
        text: '다른 곳에서 상품이나 드래프트를 지워서 반영할 수 없어요. 고친 내용은 이 화면에 남아 있어요. 최신 내용을 열면 사라져요.',
      };
    case 'refused':
      return {
        title: '적용되지 않은 값이 있어요',
        text: '상품은 반영됐지만 아래 옵션의 재고 연결이나 판매 방식은 쇼핑몰에 들어가지 않았어요. 고친 내용은 이 화면에 남아 있어요. 최신 내용을 열면 사라져요.',
      };
  }
}

export function ApplyDialog({ apply, hasHeldStock, onOpenLatest }: Props) {
  const { step, busy, error } = apply;
  const { title, text } = describe(step, hasHeldStock);
  const [picked, setPicked] = useState({ step, choices: NO_CHOICES });
  const choices = picked.step === step ? picked.choices : NO_CHOICES;

  function action(
    label: string,
    onClick: () => void,
    isReady = true
  ): ReactNode {
    return (
      <Button type="button" disabled={busy || !isReady} onClick={onClick}>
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
        {step.name === 'changed' && (
          <ChangedOptions
            options={step.options}
            choices={choices}
            disabled={busy}
            onChoose={(variantId, choice) =>
              setPicked({
                step,
                choices: new Map(choices).set(variantId, choice),
              })
            }
          />
        )}
        {step.name === 'refused' && (
          <ul
            aria-label="적용하지 못한 값"
            tabIndex={0}
            className="flex max-h-[45vh] flex-col divide-y overflow-y-auto rounded-md border"
          >
            {step.labels.map((label, index) => (
              <li
                key={index}
                className="px-3 py-2 text-sm font-medium break-words"
              >
                {label}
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
          <AlertDialogCancel disabled={busy}>
            {step.name === 'confirm' ? '더 고치기' : '닫기'}
          </AlertDialogCancel>
          {step.name === 'confirm' &&
            action(apply.isInDoubt ? '다시 확인' : '반영하기', apply.confirm)}
          {step.name === 'changed' &&
            action(
              '고른 값으로 계속하기',
              () => apply.choose(choices),
              choices.size === step.options.length
            )}
          {['conflict', 'refused', 'replaced', 'deleted'].includes(step.name) &&
            action('최신 내용 보기', onOpenLatest)}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
