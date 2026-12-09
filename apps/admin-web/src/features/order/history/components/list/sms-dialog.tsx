'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { smsGateApi } from '@/lib/api/domains/sms-gate';
import { useSendSmsGateMessage } from '@/lib/services/sms-gate';
import type { WorkRow } from '../../utils/work-rows';
import { LIST_BUTTON, LIST_BUTTON_PRIMARY } from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';

/** 고른 주문의 회원에게 안내 문자를 보낸다 */
export function SmsDialog({
  rows,
  onClose,
}: {
  rows: WorkRow[];
  onClose: () => void;
}) {
  const [members] = useState(() => {
    const byId = new Map<string, string>();

    for (const row of rows) {
      if (row.memberId) {
        byId.set(row.memberId, row.customerName || row.memberLoginId || '회원');
      }
    }

    return byId;
  });
  const [excluded] = useState(
    () => new Set(rows.filter((r) => !r.memberId).map((r) => r.orderId)).size
  );
  const [content, setContent] = useState('');
  const [checking, setChecking] = useState(false);
  const send = useSendSmsGateMessage();
  const busy = checking || send.isPending;

  const submit = async () => {
    setChecking(true);

    try {
      const { remaining } = await smsGateApi.getCapacity();

      if (remaining < members.size) {
        toast.error(
          `발송폰으로 ${remaining}명까지만 보낼 수 있습니다. 개별 메시지 전송에서 보내 주세요.`
        );

        return;
      }

      const result = await send.mutateAsync({
        userIds: [...members.keys()],
        content: content.trim(),
        category: 'INFORMATIONAL',
        nhnFallback: false,
      });

      if (result.skipped.length > 0) {
        toast.warning(
          `${result.skipped.length}명은 보내지 못했습니다: ${result.skipped[0].reason}`
        );
      }

      toast.success(`${result.queued.length}건을 발송 대기열에 넣었습니다.`);
      onClose();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : '문자를 보내지 못했습니다. 발송 기록을 확인해 주세요.'
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <ListDialog
      title="문자전송"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[520px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={busy}
            onClick={onClose}
          >
            닫기
          </button>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={busy || members.size === 0 || content.trim() === ''}
            onClick={() => void submit()}
          >
            {busy ? '보내는 중' : `${members.size}명에게 보내기`}
          </button>
        </>
      }
    >
      <p className="mb-2.5 border border-[#cfdfee] bg-[#f3f7fb] px-2.5 py-2">
        받는 회원 {members.size}명
        {members.size > 0 &&
          ` (${[...members.values()].slice(0, 5).join(', ')}${members.size > 5 ? ' 외' : ''})`}
        {excluded > 0 && ` · 비회원 주문 ${excluded}건 제외`}
      </p>
      <textarea
        aria-label="문자 내용"
        className="h-28 w-full border border-[#bbb] p-2"
        placeholder="문자 내용"
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
    </ListDialog>
  );
}
