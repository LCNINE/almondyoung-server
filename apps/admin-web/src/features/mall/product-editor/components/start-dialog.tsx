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
import type { WorkState } from '../../use-report-work';
import type { UnsettledWork, WorkKey } from '../lib/use-unsaved-work';
import type { RemainingItem, RemainingKey } from '../model/remaining';

const WORK_LABELS: Record<WorkKey, string> = {
  photos: '사진',
  options: '옵션 값',
  optionPhotos: '옵션 사진',
  stock: '새 재고',
  description: '상세설명',
  discount: '수량 할인',
  addons: '추가 상품',
};

const WORK_TEXTS: Record<WorkState, string> = {
  settled: '저장했어요',
  unsaved: '저장하지 않았어요',
  saving: '저장하고 있어요',
  failed: '저장하지 못했어요',
};

function describeWork(key: WorkKey, work: WorkState): string {
  if (key === 'options') {
    return '쓰고 추가하지 않았어요';
  }

  if (key === 'stock' && work === 'failed') {
    return '만들어졌는지 확인하지 못했어요';
  }

  return WORK_TEXTS[work];
}

type Props = {
  open: boolean;
  items: RemainingItem[];
  unsettled: UnsettledWork[];
  starting: boolean;
  error: VersionLifecycleError | null;
  isLive?: boolean;
  onOpenChange: (open: boolean) => void;
  onGo: (key: RemainingKey | WorkKey) => void;
  onStart: () => void;
};

function describe(
  missing: RemainingItem[],
  unsettled: UnsettledWork[],
  isLive: boolean
) {
  const goal = isLive ? '쇼핑몰에 반영할' : '판매를 시작할';

  if (unsettled.length > 0) {
    return {
      title: '아직 저장하지 않은 곳이 있어요',
      text: `저장이 끝나야 ${goal} 수 있어요.`,
      action: null,
    };
  }

  if (missing.some((item) => item.required && !item.unknown)) {
    return {
      title: '아직 채울 곳이 있어요',
      text: `아래를 채우면 ${goal} 수 있어요.`,
      action: null,
    };
  }

  if (isLive) {
    return {
      title: '이제 반영할 수 있어요',
      text: '창을 닫고 쇼핑몰에 반영을 다시 눌러 주세요.',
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

  if (missing.some((item) => item.key === 'price' && item.unknown)) {
    return {
      title: '이대로 시작할까요?',
      text: '판매가를 확인하지 못했어요. 판매가가 없거나 0원인 옵션이 있으면 시작되지 않아요.',
      action: '그래도 시작',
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
  unsettled,
  starting,
  error,
  isLive = false,
  onOpenChange,
  onGo,
  onStart,
}: Props) {
  const target = useRef<RemainingKey | WorkKey | null>(null);
  const missing = items.filter((item) => item.missing > 0 || item.unknown);
  const required = missing.filter((item) => item.required && !item.unknown);
  const { title, text, action } = describe(missing, unsettled, isLive);
  const lines =
    unsettled.length > 0
      ? unsettled.map(({ key, work }) => ({
          key,
          label: WORK_LABELS[key],
          note: describeWork(key, work),
          go: '보러 가기',
        }))
      : (required.length > 0 ? required : missing).map((item) => ({
          key: item.key,
          label:
            item.missing > 1 ? `${item.label} ${item.missing}개` : item.label,
          note: item.unknown ? '확인 못 함' : null,
          go: item.unknown ? '보러 가기' : '채우러 가기',
        }));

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

        {lines.length > 0 && (
          <ul className="flex flex-col divide-y rounded-md border">
            {lines.map((line) => (
              <li
                key={line.key}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="flex-1 font-medium">{line.label}</span>
                {line.note && (
                  <span className="text-xs text-gray-500">{line.note}</span>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={starting}
                  onClick={() => {
                    target.current = line.key;
                    onOpenChange(false);
                  }}
                >
                  {line.go}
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
