'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { OperationReasonFields } from '@/features/order/fulfillments/detail/operation-reason-fields';
import {
  canSubmitOperationReason,
  toOperationReasonPayload,
  type OperationReasonValue,
} from '@/features/order/fulfillments/detail/operation-reasons';
import { parseServerError } from '@/lib/api/server-error';
import { useChangeAllocationTier } from '@/lib/services/orders/mutations';
import { useAllocationTierPreview } from '@/lib/services/orders/queries';
import type {
  AllocationTier,
  AllocationTierPreview,
  ChangeAllocationTierRequest,
} from '@/lib/types/dto/fulfillment';
import {
  confirmButtonText,
  nothingToChangeText,
  previewRowsOf,
  type PreviewRow,
  tierBlockedText,
  tierChangedText,
  tierDialogTitle,
  tierErrorText,
} from './allocation-tier-copy';
import { tierReasonCodes } from './allocation-tier-reasons';

const NO_ANSWER =
  '응답을 받지 못했습니다. «같은 요청 다시 보내기»를 누르면 한 번만 처리됩니다.';
const NOTHING_MOVES = '다른 주문의 재고는 움직이지 않습니다';

const EMPTY_REASON: OperationReasonValue = { otherText: '', note: '' };

export type AllocationTierDialogTarget = {
  fulfillmentOrderId: string;
  /** 창 제목의 주문 번호. 모르면 null — 미리보기의 주문 번호가 오면 그것을 쓴다 */
  orderText: string | null;
  tier: AllocationTier;
};

type Request = {
  data: ChangeAllocationTierRequest;
  idempotencyKey: string;
};

/** 미리보기 → 사유 → 적용. target 이 null 이면 닫힘 */
export function AllocationTierDialog({
  target,
  onClose,
  onUnsettledChange,
}: {
  target: AllocationTierDialogTarget | null;
  onClose: (reason?: 'completed' | 'dismissed') => void;
  onUnsettledChange?: (unsettled: boolean) => void;
}) {
  if (!target) return null;
  return (
    <TierDialog
      key={`${target.fulfillmentOrderId}:${target.tier}`}
      target={target}
      onClose={onClose}
      onUnsettledChange={onUnsettledChange}
    />
  );
}

function TierDialog({
  target,
  onClose,
  onUnsettledChange,
}: {
  target: AllocationTierDialogTarget;
  onClose: (reason?: 'completed' | 'dismissed') => void;
  onUnsettledChange?: (unsettled: boolean) => void;
}) {
  const { fulfillmentOrderId, tier } = target;
  const previewTarget = useMemo(
    () => ({ fulfillmentOrderId, tier }),
    [fulfillmentOrderId, tier]
  );
  const preview = useAllocationTierPreview(previewTarget);
  const change = useChangeAllocationTier();
  const [reason, setReason] = useState(EMPTY_REASON);
  const [showErrors, setShowErrors] = useState(false);
  // 서버가 거절한 까닭 — 다음에 누를 때 지운다
  const [problem, setProblem] = useState<string | null>(null);
  // 주문이 취소돼 바꿀 항목이 없다 — 더 보낼 것이 없다
  const [gone, setGone] = useState(false);
  // 응답을 못 받은 요청 — 같은 키·같은 내용으로 다시 보내야 두 번 처리되지 않는다
  const [unanswered, setUnanswered] = useState<Request | null>(null);
  const [completed, setCompleted] = useState(false);
  const [sending, setSending] = useState(false);
  const data = preview.data;
  // 지금 순위는 화면이 아니라 미리보기에서 — 주문의 모든 상자를 보고, 다시 읽으면 따라 바뀐다
  const reasonCodes = tierReasonCodes(tier, data?.from);
  const busy = change.isPending || sending;

  useEffect(() => {
    onUnsettledChange?.(busy || unanswered !== null);
  }, [busy, onUnsettledChange, unanswered]);
  const previewGone =
    preview.isError && parseServerError(preview.error).status === 404;
  const orderText = data?.orderNos.length
    ? data.orderNos.join(', ')
    : target.orderText;
  const appliable =
    !!data &&
    !preview.isError &&
    !data.blocked &&
    !data.nothingToChange &&
    !gone &&
    !previewGone &&
    !completed;

  const send = async (request: Request) => {
    setSending(true);
    setProblem(null);
    try {
      await change.mutateAsync(request);
      setUnanswered(null);
      toast.success(tierChangedText(tier));
      setCompleted(true);
      onClose('completed');
    } catch (error) {
      const { status, code } = parseServerError(error);
      if (status === null || status >= 500) {
        setUnanswered(request);
        return;
      }
      setUnanswered(null);
      // BLOCKED 는 다시 읽은 미리보기의 안내가 같은 말을 한다 — 두 줄로 겹치지 않게 한 줄만
      if (code !== 'ALLOCATION_TIER_BLOCKED') setProblem(tierErrorText(error));
      if (status === 404) {
        setGone(true);
        return;
      }
      // 잠시 붐빈 것뿐이면 본 미리보기 그대로 다시 누르면 된다
      if (code === 'STOCK_ALLOCATION_BUSY' || code === 'DEADLOCK_RETRY') return;
      void preview.refetch();
    } finally {
      setSending(false);
    }
  };

  const submit = () => {
    if (!data) return;
    if (!canSubmitOperationReason('allocation_tier', reason, reasonCodes)) {
      setShowErrors(true);
      return;
    }
    void send({
      data: {
        fulfillmentOrderId,
        tier,
        previewToken: data.token,
        ...toOperationReasonPayload('allocation_tier', reason),
      },
      idempotencyKey: crypto.randomUUID(),
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose('dismissed')}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tierDialogTitle(orderText, tier)}</DialogTitle>
        </DialogHeader>
        {problem && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {problem}
          </p>
        )}
        {completed && (
          <p role="status" className="text-sm">
            {tierChangedText(tier)}
          </p>
        )}
        {preview.isPending ? (
          <p className="text-sm text-muted-foreground">재고를 확인하는 중…</p>
        ) : previewGone ? (
          !gone && <p className="text-sm">{tierErrorText(preview.error)}</p>
        ) : !data || preview.isError ? (
          // 다시 읽기가 실패하면 React Query 가 옛 data 를 들고 있다 — 옛 토큰으로 적용하게 두지 않는다
          <div role="alert" className="flex items-center gap-2 text-sm">
            <span>재고를 확인하지 못했습니다.</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void preview.refetch()}
            >
              다시 시도
            </Button>
          </div>
        ) : data.blocked ? (
          <p className="break-keep text-sm">{tierBlockedText(data.blocked)}</p>
        ) : data.nothingToChange ? (
          <p className="text-sm">{nothingToChangeText(tier)}</p>
        ) : (
          !gone && (
            <div className="space-y-4">
              <PreviewSummary preview={data} />
              {!unanswered && (
                <OperationReasonFields
                  type="allocation_tier"
                  value={reason}
                  onChange={setReason}
                  codes={reasonCodes}
                  showErrors={showErrors}
                />
              )}
            </div>
          )
        )}
        {unanswered && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {NO_ANSWER}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onClose('dismissed')}
          >
            닫기
          </Button>
          {unanswered ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void send(unanswered)}
            >
              같은 요청 다시 보내기
            </Button>
          ) : (
            appliable && (
              <Button
                type="button"
                disabled={busy || preview.isFetching}
                onClick={submit}
              >
                {confirmButtonText(tier)}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewSummary({ preview }: { preview: AllocationTierPreview }) {
  const rows = previewRowsOf(preview);
  return (
    <div className="space-y-3 text-sm">
      {rows.nothingMoves ? (
        <p className="break-keep">{NOTHING_MOVES}</p>
      ) : (
        <>
          <RowGroup title="재고를 받습니다" rows={rows.gains} />
          <RowGroup title="재고를 내줍니다" rows={rows.losses} />
        </>
      )}
      {rows.unaffected.length > 0 && (
        <section className="space-y-1">
          <h3 className="font-semibold">영향 없음</h3>
          <ul
            role="list"
            aria-label="영향 없음"
            className="space-y-1 text-muted-foreground"
          >
            {rows.unaffected.map((text, index) => (
              <li key={index} className="break-keep">
                {text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function RowGroup({ title, rows }: { title: string; rows: PreviewRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="space-y-1">
      <h3 className="font-semibold">{title}</h3>
      <ul role="list" aria-label={title} className="space-y-1.5">
        {rows.map((row, index) => (
          <li key={index} className="break-keep">
            <span className="font-medium">{row.text}</span>{' '}
            <span className="tabular-nums">{row.qtyText}</span>
            {row.outcome && (
              <span className="block text-muted-foreground">{row.outcome}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
