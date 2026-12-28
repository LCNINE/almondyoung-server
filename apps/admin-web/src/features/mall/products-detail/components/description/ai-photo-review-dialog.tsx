'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { cn } from '@/lib/utils/ui';
import { ConfirmDialog } from './confirm-dialog';
import type { DraftPhotoReading } from './generate-ai-draft';

type Props = {
  photos: DraftPhotoReading[];
  leftOut: number[];
  working: 'reading' | 'writing' | null;
  readError?: string;
  writeError?: string;
  onToggle: (order: number) => void;
  onReadAgain: () => void;
  onWrite: () => void;
  onCancel: () => void;
};

function listReasons(
  { isRead, sameProduct, duplicateOf, order }: DraftPhotoReading,
  photos: DraftPhotoReading[]
): string[] {
  const original = photos.find(
    (photo) => photo.fileId === duplicateOf && photo.order < order
  );

  return [
    isRead ? '' : '읽지 못했어요',
    original ? `${original.order + 1}번과 같은 사진이에요` : '',
    sameProduct ? '' : '다른 상품으로 보여요',
  ].filter(Boolean);
}

export function AiPhotoReviewDialog({
  photos,
  leftOut,
  working,
  readError,
  writeError,
  onToggle,
  onReadAgain,
  onWrite,
  onCancel,
}: Props) {
  const [isAsking, setIsAsking] = useState(false);
  const kept = photos.filter(({ order }) => !leftOut.includes(order));
  const unreadCount = photos.filter(({ isRead }) => !isRead).length;
  const colorCount = kept.filter(({ kind }) => kind === '옵션색상').length;
  const isAllOther = photos.every(
    ({ sameProduct, duplicateOf }) => !sameProduct || duplicateOf !== null
  );
  const canWrite = kept.some(({ isRead }) => isRead);

  return (
    <Dialog open onOpenChange={() => setIsAsking(true)}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-4 sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>
            {unreadCount < photos.length
              ? `사진 ${photos.length - unreadCount}장을 읽었어요`
              : `사진 ${photos.length}장을 못 읽었어요`}
          </DialogTitle>
          <DialogDescription>
            글을 쓰기 전에 사진마다 무엇으로 읽었는지 확인해 주세요. 사진을
            누르면 빼거나 다시 넣어요.
          </DialogDescription>
        </DialogHeader>

        {unreadCount > 0 ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
          >
            <div>
              <p className="font-medium">
                사진 {unreadCount}장을 읽지 못했어요.
              </p>
              {readError ? (
                <p className="text-xs text-gray-600">{readError}</p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={working !== null}
              onClick={onReadAgain}
            >
              {working === 'reading' ? '읽고 있어요' : '다시 읽기'}
            </Button>
          </div>
        ) : null}

        <ul className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto p-0.5 sm:grid-cols-4">
          {photos.map((photo) => {
            const { fileId, order, kind, content, isRead } = photo;
            const isKept = !leftOut.includes(order);
            const reasons = listReasons(photo, photos);

            return (
              <li key={order}>
                <button
                  type="button"
                  aria-pressed={isKept}
                  disabled={working !== null}
                  onClick={() => onToggle(order)}
                  className={cn(
                    'flex size-full flex-col gap-1 rounded-md border p-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-[#1c84c6]',
                    isKept ? 'border-[#1c84c6]' : 'border-gray-200 bg-gray-50'
                  )}
                >
                  <img
                    src={resolvePublicFileUrl(fileId) ?? ''}
                    alt=""
                    className={cn(
                      'aspect-square w-full rounded-sm bg-gray-100 object-contain',
                      !isKept && 'opacity-40'
                    )}
                  />
                  <span className="flex justify-between gap-1 font-medium">
                    <span>
                      {order + 1}. {isRead ? kind : '사진'}
                    </span>
                    <span className={isKept ? 'text-[#1c84c6]' : ''}>
                      {isKept ? '넣어요' : '뺐어요'}
                    </span>
                  </span>
                  {reasons.map((reason) => (
                    <span key={reason} className="font-medium text-gray-900">
                      {reason}
                    </span>
                  ))}
                  {content ? (
                    <span className="line-clamp-3 text-gray-600">
                      {content}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>

        <div className="text-xs text-gray-600">
          <p>고른 순서대로 글에 넣어요.</p>
          {colorCount > 1 ? (
            <p>색상 사진 {colorCount}장은 한 곳에 모아서 보여 줘요.</p>
          ) : null}
        </div>

        <div aria-live="polite" className="text-sm font-medium empty:hidden">
          {working === 'writing' ? '글을 쓰고 있어요. 1분쯤 걸려요.' : null}
          {working === null && !canWrite
            ? isAllOther
              ? '사진이 모두 다른 상품으로 보여요. 그래도 쓰려면 넣을 사진을 눌러 주세요.'
              : '읽은 사진을 한 장 이상 남겨 주세요.'
            : null}
          {working === null && canWrite && writeError ? writeError : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsAsking(true)}
          >
            취소
          </Button>
          <Button
            type="button"
            disabled={working !== null || !canWrite}
            onClick={onWrite}
            className="bg-[#1c84c6] text-white hover:bg-[#1a7bb9]"
          >
            {working === 'writing' ? '쓰고 있어요' : '이 사진으로 쓰기'}
          </Button>
        </DialogFooter>

        <ConfirmDialog
          confirmation={
            isAsking
              ? {
                  title: 'AI 초안을 그만 만들까요?',
                  text: '사진을 읽은 결과가 사라져요. 쓰던 상세설명은 그대로 남아요.',
                  action: '그만두기',
                  cancel: '계속 확인하기',
                  answer: () => undefined,
                }
              : null
          }
          onAnswer={(confirmed) => {
            setIsAsking(false);

            if (confirmed) {
              onCancel();
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
