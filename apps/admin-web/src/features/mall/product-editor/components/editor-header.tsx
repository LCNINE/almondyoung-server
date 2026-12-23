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
import type { HeldInput } from '../lib/save-plan';
import type { SaveState } from '../lib/save-queue';

const APP_BAR_HEIGHT = 58;
const GAP = 12;

type Props = {
  masterId: string;
  versionId: string;
  name: string;
  state: SaveState;
  held: HeldInput[];
  locked: boolean;
  uploading: boolean;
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

function SaveStatus({
  state,
  held,
  onRetry,
}: Pick<Props, 'state' | 'held' | 'onRetry'>) {
  if (state === 'error') {
    return (
      <span role="alert" className="flex items-center gap-2 text-destructive">
        저장하지 못했어요. 다시 시도해 주세요.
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

  return (
    <span>
      {state === 'saved' ? '방금 저장했어요.' : '바꾼 내용은 저절로 저장돼요.'}
    </span>
  );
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

export function EditorHeader({
  masterId,
  versionId,
  name,
  state,
  held,
  locked,
  uploading,
  onRetry,
  onLater,
  onDelete,
  onStart,
}: Props) {
  const headerRef = useRef<HTMLElement>(null);
  useScrollRoomBelow(headerRef);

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
              className="size-2 rounded-full border-2 border-gray-400"
            />
            드래프트
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="드래프트가 뭔가요?">
                <CircleHelp className="size-4 text-gray-500" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              아직 팔지 않는, 쓰는 중인 상품이에요. 손님에게는 안 보여요. 판매
              시작을 누르면 쇼핑몰에 나가요.
            </TooltipContent>
          </Tooltip>
        </div>
        <div aria-live="polite" className="mt-0.5 text-sm text-gray-500">
          <SaveStatus state={state} held={held} onRetry={onRetry} />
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
        {!locked && (
          <Can run={useDeleteDraftProductVersion}>
            <Button type="button" variant="ghost" size="sm" onClick={onDelete}>
              드래프트 지우기
            </Button>
          </Can>
        )}
        <Button type="button" variant="outline" onClick={onLater}>
          나중에 이어 쓰기
        </Button>
        {!locked && (
          <Can run={usePublishProductVersion}>
            <Button type="button" disabled={uploading} onClick={onStart}>
              판매 시작
            </Button>
          </Can>
        )}
      </div>
    </header>
  );
}
