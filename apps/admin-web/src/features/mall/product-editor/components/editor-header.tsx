'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { CircleHelp } from 'lucide-react';
import { Can } from '@/components/auth/can';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  useDeleteDraftProductVersion,
  usePublishProductVersion,
} from '@/lib/services/products/mutations';
import { cn } from '@/lib/utils/ui';
import type { HeldInput } from '../lib/save-plan';
import type { ApplyEnd } from '../lib/use-apply';
import type { SaveState } from '../lib/save-queue';

const APP_BAR_HEIGHT = 58;
const GAP = 12;

type LiveState = {
  hasDraft: boolean;
  hasHeldStock: boolean;
  draftError: 'refused' | 'unknown' | null;
  problem: 'doubt' | ApplyEnd | null;
};

type Props = {
  masterId: string;
  versionId: string;
  name: string;
  state: SaveState;
  held: HeldInput[];
  locked: boolean;
  uploading: boolean;
  isStopped: boolean;
  isLinkedElsewhere: boolean;
  isViewOnly: boolean;
  live?: LiveState;
  onRetry: () => void;
  onLater: () => void;
  onDelete: () => void;
  onStart: () => void;
};

export const HELD_REASONS: Record<HeldInput, string> = {
  name: '상품명이 비어 있어서 아직 저장하지 않았어요.',
  options: '옵션에 빈칸이 있어서 아직 저장하지 않았어요.',
  permission: '저장할 권한이 있는지 확인하고 있어요.',
  unconfirmed: '저장됐는지 확인하지 못했어요.',
};

const PROBLEMS: Record<'doubt' | ApplyEnd, { text: string; button: string }> = {
  doubt: {
    text: '쇼핑몰에 반영했는지 아직 몰라요.',
    button: '이어서 반영하기',
  },
  partial: {
    text: '쇼핑몰에 들어가지 않은 값이 있어요.',
    button: '적용되지 않은 값 보기',
  },
  replaced: {
    text: '반영된 뒤 다른 버전으로 바뀌었어요.',
    button: '최신 내용 확인하기',
  },
  deleted: {
    text: '반영하려던 내용이 삭제됐어요.',
    button: '최신 내용 확인하기',
  },
};

function explainFailure(
  live: LiveState | undefined,
  isLinkedElsewhere: boolean
): string {
  if (isLinkedElsewhere) {
    return '그 사이 다른 곳에서 재고를 연결한 옵션이 있어서 저장하지 못했어요. 새로고침하면 지금 연결을 볼 수 있어요.';
  }

  switch (live?.draftError) {
    case 'refused':
      return '드래프트를 만들지 못해서 저장하지 않았어요.';
    case 'unknown':
      return '드래프트를 만들었는지 확인하지 못했어요. 다시 시도하면 먼저 확인할게요.';
    default:
      return '저장하지 못했어요. 다시 시도해 주세요.';
  }
}

function explainSaved(state: SaveState, live: LiveState | undefined): string {
  if (!live) {
    return state === 'saved'
      ? '방금 저장했어요.'
      : '바꾼 내용은 저절로 저장돼요.';
  }

  if (live.hasHeldStock) {
    return `바꾼 재고 연결과 판매 방식은 쇼핑몰에 반영할 때 저장돼요.${live.hasDraft ? ' 나머지는 드래프트에 저장했어요.' : ''}`;
  }

  return live.hasDraft
    ? '바꾼 내용은 드래프트에 저장했어요. 쇼핑몰에는 아직 안 보여요.'
    : '쇼핑몰에 보이는 내용 그대로예요.';
}

function SaveStatus({
  state,
  held,
  isStopped,
  isLinkedElsewhere,
  live,
  onRetry,
}: Pick<
  Props,
  'state' | 'held' | 'isStopped' | 'isLinkedElsewhere' | 'live' | 'onRetry'
>) {
  if (isStopped) {
    return <span className="text-destructive">저장을 멈췄어요.</span>;
  }

  if (live?.problem) {
    return (
      <span role="alert" className="text-destructive">
        {PROBLEMS[live.problem].text}
      </span>
    );
  }

  if (state === 'error') {
    return (
      <span role="alert" className="flex items-center gap-2 text-destructive">
        {explainFailure(live, isLinkedElsewhere)}
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          다시 시도
        </Button>
      </span>
    );
  }

  if (state === 'saving') {
    return (
      <span className="flex items-center gap-1.5">
        <Spinner size="sm" />
        저장 중
      </span>
    );
  }

  if (held.length > 0) {
    return <span>{HELD_REASONS[held[0]]}</span>;
  }

  return <span>{explainSaved(state, live)}</span>;
}

function useScrollRoomBelow(header: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = header.current;

    if (!element) {
      return;
    }

    const root = document.documentElement;
    const before = root.style.scrollPaddingTop;

    function measure(target: HTMLElement) {
      const top = parseFloat(getComputedStyle(target).top) || APP_BAR_HEIGHT;
      root.style.setProperty(
        '--editor-top',
        `${top + target.offsetHeight + GAP}px`
      );
    }

    measure(element);
    root.style.scrollPaddingTop = 'var(--editor-top)';
    const observer = new ResizeObserver(() => measure(element));
    observer.observe(element);

    return () => {
      observer.disconnect();
      root.style.removeProperty('--editor-top');
      root.style.scrollPaddingTop = before;
    };
  }, [header]);
}

function readStartLabel(live: LiveState | undefined): string {
  if (!live) {
    return '판매 시작';
  }

  return live.problem ? PROBLEMS[live.problem].button : '쇼핑몰에 반영';
}

export function EditorHeader({
  masterId,
  versionId,
  name,
  state,
  held,
  locked,
  uploading,
  isStopped,
  isLinkedElsewhere,
  isViewOnly,
  live,
  onRetry,
  onLater,
  onDelete,
  onStart,
}: Props) {
  const headerRef = useRef<HTMLElement>(null);
  useScrollRoomBelow(headerRef);
  const hasDraft = !isViewOnly && (!live || (live.hasDraft && !live.problem));
  const canStart = !locked && !isStopped && !isViewOnly;
  const startLabel = readStartLabel(live);

  return (
    <header
      ref={headerRef}
      className="shadow-card sticky top-[61px] z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white px-6 py-3 lg:top-[58px]"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-lg font-bold">
            {name.trim() || '이름 없는 상품'}
          </h1>
          <span className="flex shrink-0 items-center gap-1.5 text-sm font-bold text-gray-800">
            <span
              aria-hidden
              className={cn(
                'size-2 rounded-full',
                live ? 'bg-green-600' : 'border-2 border-gray-400'
              )}
            />
            {live ? '판매 중' : '드래프트'}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={live ? '판매 중이 뭔가요?' : '드래프트가 뭔가요?'}
              >
                <CircleHelp className="size-4 text-gray-500" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              {live
                ? '쇼핑몰에서 팔고 있는 상품이에요. 여기서 고쳐도 쇼핑몰은 바로 바뀌지 않아요. 쇼핑몰에 반영을 눌러야 바뀌어요.'
                : '아직 팔지 않는, 쓰는 중인 상품이에요. 손님에게는 안 보여요. 판매 시작을 누르면 쇼핑몰에 나가요.'}
            </TooltipContent>
          </Tooltip>
        </div>
        <div aria-live="polite" className="mt-0.5 text-sm text-gray-500">
          {isViewOnly ? (
            <span>볼 수만 있어요.</span>
          ) : (
            <SaveStatus
              state={state}
              held={held}
              isStopped={isStopped}
              isLinkedElsewhere={isLinkedElsewhere}
              live={live}
              onRetry={onRetry}
            />
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm">
          <ShellLink
            href={`/mall/products-list/${masterId}/versions?versionId=${versionId}`}
          >
            버전 보기
          </ShellLink>
        </Button>
        {hasDraft && !locked && !isStopped && (
          <Can run={useDeleteDraftProductVersion}>
            <Button type="button" variant="ghost" size="sm" onClick={onDelete}>
              {live ? '바꾼 내용 취소' : '드래프트 지우기'}
            </Button>
          </Can>
        )}
        {hasDraft && (
          <Button type="button" variant="outline" onClick={onLater}>
            나중에 이어 쓰기
          </Button>
        )}
        {canStart && (
          <Can run={usePublishProductVersion}>
            <Button type="button" disabled={uploading} onClick={onStart}>
              {startLabel}
            </Button>
          </Can>
        )}
      </div>
    </header>
  );
}
