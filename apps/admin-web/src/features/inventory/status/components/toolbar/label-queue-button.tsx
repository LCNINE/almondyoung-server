'use client';

import { toast } from 'sonner';
import { LIST_BUTTON } from '@/components/common/list-styles';
import { useLabelQueue } from '@/features/inventory/label-queue/hooks/use-label-queue';

const QUEUE_PATH = '/inventory/label-queue';
const NAME = 'labelQueueWindow';
const FEATURES = 'width=1400,height=889,scrollbars=yes,resizable=yes';

function pathOf(opened: Window): string | null {
  try {
    return opened.location.pathname;
  } catch {
    return null;
  }
}

function openLabelQueueWindow() {
  const opened = window.open('', NAME, FEATURES);
  const shown =
    opened && pathOf(opened) !== QUEUE_PATH
      ? window.open(QUEUE_PATH, NAME, FEATURES)
      : opened;

  if (!shown) {
    toast.error(
      '팝업이 막혀 인쇄대기 목록을 열지 못했어요. 브라우저에서 팝업을 허용해 주세요'
    );

    return;
  }

  shown.focus();
}

export function LabelQueueButton({
  className = LIST_BUTTON,
}: {
  className?: string;
}) {
  const queue = useLabelQueue('created');

  return (
    <button type="button" className={className} onClick={openLabelQueueWindow}>
      {queue.isError
        ? '인쇄대기 목록 (못 불러옴)'
        : queue.data
          ? `인쇄대기 목록 ${queue.data.length}`
          : '인쇄대기 목록'}
    </button>
  );
}
