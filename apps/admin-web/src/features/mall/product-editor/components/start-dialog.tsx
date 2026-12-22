'use client';

import { useRef } from 'react';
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
import type { VersionLifecycleError } from '../../products-detail/components/version-lifecycle-actions/version-lifecycle-actions-model';
import type { RemainingItem, RemainingKey } from '../model/remaining';

type Props = {
  open: boolean;
  items: RemainingItem[];
  starting: boolean;
  error: VersionLifecycleError | null;
  onOpenChange: (open: boolean) => void;
  onGo: (key: RemainingKey) => void;
  onStart: () => void;
};

function describe(missing: RemainingItem[]) {
  if (missing.some((item) => item.required)) {
    return {
      title: '아직 채울 곳이 있어요',
      text: '아래를 채우면 판매를 시작할 수 있어요.',
      action: null,
    };
  }

  if (missing.length === 0) {
    return {
      title: '판매를 시작할까요?',
      text: '지금 내용이 쇼핑몰에 나가요.',
      action: '판매 시작',
    };
  }

  return {
    title: '이대로 시작할까요?',
    text: missing.some((item) => item.key === 'stock')
      ? '재고를 연결하지 않은 옵션은 주문이 들어와도 출고할 수 없어요.'
      : '빠진 곳을 확인해 주세요.',
    action: '그래도 시작',
  };
}

export function StartDialog({
  open,
  items,
  starting,
  error,
  onOpenChange,
  onGo,
  onStart,
}: Props) {
  const target = useRef<RemainingKey | null>(null);
  const missing = items.filter((item) => item.missing > 0);
  const required = missing.filter((item) => item.required);
  const shown = required.length > 0 ? required : missing;
  const { title, text, action } = describe(missing);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!starting) {
          onOpenChange(next);
        }
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (target.current) {
            event.preventDefault();
            onGo(target.current);
            target.current = null;
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>

        {shown.length > 0 && (
          <ul className="flex flex-col divide-y rounded-md border">
            {shown.map((item) => (
              <li
                key={item.key}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="font-medium">
                  {item.label}
                  {item.missing > 1 && ` ${item.missing}개`}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={starting}
                  onClick={() => {
                    target.current = item.key;
                    onOpenChange(false);
                  }}
                >
                  채우러 가기
                </Button>
              </li>
            ))}
          </ul>
        )}

        {error && (
          <div role="alert" className="text-sm text-destructive">
            <p>{error.title}</p>
            {error.details.map((detail) => (
              <p key={detail}>{detail}</p>
            ))}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={starting}>닫기</AlertDialogCancel>
          {action && (
            <Button type="button" disabled={starting} onClick={onStart}>
              {starting && <Spinner size="sm" />}
              {action}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
