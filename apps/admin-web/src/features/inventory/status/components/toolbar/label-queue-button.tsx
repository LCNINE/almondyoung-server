'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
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

const BLOCKED =
  '팝업이 막혀 인쇄대기 목록을 열지 못했어요. 브라우저에서 팝업을 허용해 주세요';

export function LabelQueueButton({
  reload,
  onOpened,
}: {
  reload: boolean;
  onOpened: () => void;
}) {
  const queue = useLabelQueue('created');
  const [asking, setAsking] = useState<Window | null>(null);

  const load = () => {
    const opened = window.open(QUEUE_PATH, NAME, FEATURES);

    if (!opened) {
      toast.error(BLOCKED);

      return;
    }

    opened.focus();
    onOpened();
  };

  const open = () => {
    const opened = window.open('', NAME, FEATURES);

    if (!opened) {
      toast.error(BLOCKED);

      return;
    }

    if (pathOf(opened) !== QUEUE_PATH) {
      load();

      return;
    }

    if (reload) {
      setAsking(opened);

      return;
    }

    opened.focus();
  };

  return (
    <>
      <button type="button" className={LIST_BUTTON} onClick={open}>
        {queue.isError
          ? '인쇄대기 목록 (못 불러옴)'
          : queue.data
            ? `인쇄대기 목록 ${queue.data.length}`
            : '인쇄대기 목록'}
      </button>

      {asking && (
        <ListDialog
          title="인쇄대기 목록"
          className="sm:max-w-[420px]"
          onClose={() => setAsking(null)}
          footer={
            <>
              <button
                type="button"
                className={LIST_BUTTON_PRIMARY}
                onClick={() => {
                  setAsking(null);
                  load();
                }}
              >
                새로 불러오기
              </button>
              <button
                type="button"
                className={LIST_BUTTON}
                autoFocus
                onClick={() => {
                  asking.focus();
                  setAsking(null);
                }}
              >
                그대로 보기
              </button>
            </>
          }
        >
          <p className="py-4 text-center text-[13px]">
            인쇄대기 창을 새로 불러올까요? 그 창에서 저장 중인 매수가 있으면
            끝난 뒤 눌러 주세요
          </p>
        </ListDialog>
      )}
    </>
  );
}
