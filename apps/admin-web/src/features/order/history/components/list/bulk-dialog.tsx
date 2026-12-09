'use client';

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { actionFailureMessage } from '@/features/order/fulfillments/detail/shipment-action-copy';
import { recallConfirmText } from '@/features/order/fulfillments/detail/shipment-owner';
import { OperationReasonFields } from '@/features/order/fulfillments/detail/operation-reason-fields';
import {
  REQUEST_CHANNEL_OPTIONS,
  canSubmitOperationReason,
  toOperationReasonPayload,
  type OperationReasonValue,
  type ReasonedOperationType,
} from '@/features/order/fulfillments/detail/operation-reasons';
import {
  nothingToChangeText,
  tierBlockedText,
  tierErrorText,
} from '@/features/order/allocation-tier/allocation-tier-copy';
import { TIER_REASON_CODES } from '@/features/order/allocation-tier/allocation-tier-reasons';
import { orders } from '@/lib/api/domains';
import { getServerDenyMessage, parseServerError } from '@/lib/api/server-error';
import {
  useAdminCancelSalesOrder,
  useChangeAllocationTier,
  useRecallShipment,
  useVoidWaybill,
} from '@/lib/services/orders';
import type { ShipmentRecallReason } from '@/lib/types/dto/fulfillment';
import {
  bulkItemsOf,
  type BulkAction,
  type BulkTarget,
  type WorkRow,
} from '../../utils/work-rows';
import {
  CANCELLED_BY_ADMIN,
  CANCEL_REASON_CODES,
} from '../modals/cancel-order-modal';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';

const TITLE: Record<BulkAction, string> = {
  waybill: '송장삭제',
  recall: '발송취소',
  hold: '재고할당제외',
  unhold: '할당제외해제',
  priority: '우선할당',
  unpriority: '할당취소',
  cancel: '취소하기',
  soldout: '품절취소',
};

const REASON_TYPE: Partial<Record<BulkAction, ReasonedOperationType>> = {
  waybill: 'waybill_void',
  recall: 'recall',
  hold: 'allocation_tier',
  unhold: 'allocation_tier',
  priority: 'allocation_tier',
  unpriority: 'allocation_tier',
};

const REASON_CODES: Partial<Record<BulkAction, readonly string[]>> =
  TIER_REASON_CODES;

const RECALL_REASONS: readonly string[] = [
  'carrier_handoff_failed',
  'dispatch_mistake',
  'address_correction',
  'package_recovered',
] satisfies ShipmentRecallReason[];

const isRecallReason = (
  code: string | undefined
): code is ShipmentRecallReason =>
  code !== undefined && RECALL_REASONS.includes(code);

type Outcome = { ok: boolean; text: string; unanswered?: boolean };

const UNANSWERED = '응답을 받지 못함. 다시 보내면 한 번만 처리';

/** 응답이 없었던 요청. 같은 키·같은 내용으로만 다시 보낸다 */
const isUnanswered = (error: unknown) => {
  const { status } = parseServerError(error);

  return status === null || status >= 500;
};

export function BulkDialog({
  action,
  rows,
  onClose,
  onDone,
}: {
  action: BulkAction;
  rows: WorkRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  // 처리하는 동안 목록이 새로 고쳐져도 확인한 대상이 바뀌지 않게 열 때 고정한다
  const [items] = useState(() => bulkItemsOf(action, rows));
  const [reason, setReason] = useState<OperationReasonValue>({
    otherText: '',
    note: '',
  });
  const [cancelReason, setCancelReason] = useState(
    action === 'soldout' ? 'OUT_OF_STOCK' : 'ADMIN_REQUEST'
  );
  const [channel, setChannel] = useState('');
  const [recovered, setRecovered] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const keys = useRef(new Map<string, string>());
  const tierTokens = useRef(new Map<string, string>());
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const queryClient = useQueryClient();
  const voidWaybill = useVoidWaybill();
  const recall = useRecallShipment();
  const changeTier = useChangeAllocationTier();
  const cancel = useAdminCancelSalesOrder();

  const reasonType = REASON_TYPE[action];
  const reasonCodes = REASON_CODES[action];
  const isCancel = action === 'cancel' || action === 'soldout';
  const targets = items.filter((item) => item.target !== null);
  const unanswered = targets.filter(
    (item) => outcomes[item.key]?.unanswered
  ).length;
  const needsChannel = isCancel && cancelReason === 'CUSTOMER_REQUEST';

  const valid =
    (!reasonType ||
      canSubmitOperationReason(reasonType, reason, reasonCodes)) &&
    (!needsChannel || channel !== '') &&
    (action !== 'recall' || recovered);

  const keyOf = (itemKey: string) => {
    const key = keys.current.get(itemKey) ?? crypto.randomUUID();
    keys.current.set(itemKey, key);

    return key;
  };

  const runOne = async (
    itemKey: string,
    target: BulkTarget
  ): Promise<Outcome> => {
    const idempotencyKey = keyOf(itemKey);

    switch (target.kind) {
      case 'waybill':
        await voidWaybill.mutateAsync({
          waybillId: target.waybillId,
          shipmentId: target.shipmentId,
          data: toOperationReasonPayload('waybill_void', reason),
          idempotencyKey,
        });

        return { ok: true, text: '완료' };
      case 'recall': {
        if (!isRecallReason(reason.reasonCode)) {
          return { ok: false, text: '사유를 골라 주세요.' };
        }

        const note = reason.note.trim();
        const result = await recall.mutateAsync({
          shipmentId: target.shipmentId,
          data: {
            dispatchAttemptId: target.dispatchAttemptId,
            expectedManifestVersion: target.manifestVersion,
            physicalRecoveryConfirmed: true,
            reason: reason.reasonCode,
            ...(note ? { note } : {}),
          },
          idempotencyKey,
        });

        return result.operationStatus === 'completed'
          ? { ok: true, text: '완료' }
          : { ok: true, text: '접수됨. 상자 상세에서 결과 확인' };
      }
      case 'tier': {
        let previewToken = tierTokens.current.get(itemKey);

        if (!previewToken) {
          const preview = await orders.fulfillmentOrder.previewAllocationTier({
            fulfillmentOrderId: target.fulfillmentOrderId,
            tier: target.tier,
          });

          if (preview.blocked) {
            return {
              ok: false,
              text: tierBlockedText(preview.blocked) ?? '처리 불가',
            };
          }

          if (preview.nothingToChange) {
            return { ok: true, text: nothingToChangeText(target.tier) };
          }

          previewToken = preview.token;
          tierTokens.current.set(itemKey, previewToken);
        }

        await changeTier.mutateAsync({
          data: {
            fulfillmentOrderId: target.fulfillmentOrderId,
            tier: target.tier,
            previewToken,
            ...toOperationReasonPayload('allocation_tier', reason),
          },
          idempotencyKey,
        });

        return { ok: true, text: '완료' };
      }
      case 'cancel': {
        const result = await cancel.mutateAsync({
          id: target.salesOrderId,
          body: {
            lines: target.lines,
            reasonCode: cancelReason,
            cancelledBy: CANCELLED_BY_ADMIN,
            ...(needsChannel ? { requestChannel: channel } : {}),
          },
          idempotencyKey,
        });

        return {
          ok: true,
          text: 'requestId' in result ? '취소 요청됨' : '완료',
        };
      }
    }
  };

  const failureText = (target: BulkTarget, error: unknown) => {
    if (target.kind === 'recall') {
      return actionFailureMessage(error, 'recall');
    }

    if (target.kind === 'tier') {
      return tierErrorText(error);
    }

    return getServerDenyMessage(
      error,
      '처리하지 못했습니다. 새로고침 후 상태를 확인해 주세요.'
    );
  };

  const submit = async () => {
    if (!valid) {
      setShowErrors(true);

      return;
    }

    setRunning(true);

    // 순위 변경은 앞 건이 뒤 건의 재고를 바꾸므로 하나씩 처리한다
    for (const { key, target } of targets) {
      if (!target || (finished && !outcomes[key]?.unanswered)) {
        continue;
      }

      let outcome: Outcome;

      try {
        outcome = await runOne(key, target);
      } catch (error) {
        outcome = isUnanswered(error)
          ? { ok: false, text: UNANSWERED, unanswered: true }
          : { ok: false, text: failureText(target, error) };
      }

      setOutcomes((prev) => ({ ...prev, [key]: outcome }));
    }

    setRunning(false);
    setFinished(true);
    void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    onDone();
  };

  return (
    <ListDialog
      title={TITLE[action]}
      onClose={onClose}
      locked={running}
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={running}
            onClick={onClose}
          >
            닫기
          </button>
          {finished && unanswered > 0 && (
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              disabled={running}
              onClick={() => void submit()}
            >
              {running ? '처리 중' : `응답 없는 ${unanswered}건 다시 보내기`}
            </button>
          )}
          {!finished && (
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              disabled={running || targets.length === 0}
              onClick={() => void submit()}
            >
              {running ? '처리 중' : `${TITLE[action]} ${targets.length}건`}
            </button>
          )}
        </>
      }
    >
      <p className="mb-2.5 border border-[#cfdfee] bg-[#f3f7fb] px-2.5 py-2">
        처리 가능 <b>{targets.length}건</b>
        {items.length > targets.length &&
          ` · 제외 ${items.length - targets.length}건`}
        {reasonType === 'allocation_tier' && (
          <span className="block">
            주문 전체에 적용되고, 다른 주문에 배정된 재고가 움직일 수 있습니다.
          </span>
        )}
        {isCancel && (
          <span className="block">
            결제 환불까지 진행됩니다. 무통장 주문은 취소 뒤 목록에서 환불 계좌를
            입력합니다.
          </span>
        )}
      </p>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>주문번호</th>
            <th>대상</th>
            <th>결과</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const outcome = outcomes[item.key];
            const failed = item.blocked !== null || outcome?.ok === false;

            return (
              <tr key={item.key}>
                <td className="whitespace-nowrap text-center">
                  {item.orderNo}
                </td>
                <td>{item.text}</td>
                <td className={failed ? 'text-[#bf2a1e]' : undefined}>
                  {item.blocked ?? outcome?.text ?? '처리 가능'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!finished && targets.length > 0 && (
        <div className="mt-4 space-y-3">
          {reasonType && (
            <OperationReasonFields
              type={reasonType}
              value={reason}
              onChange={setReason}
              codes={reasonCodes}
              showErrors={showErrors}
            />
          )}
          {action === 'recall' && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={recovered}
                onChange={(e) => setRecovered(e.target.checked)}
              />
              {recallConfirmText(false)}
            </label>
          )}
          {isCancel && (
            <label className="flex items-center gap-2">
              취소 사유
              <select
                className="h-8 border border-[#bbb] px-2"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              >
                {CANCEL_REASON_CODES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {needsChannel && (
            <label className="flex items-center gap-2">
              요청 경로
              <select
                className="h-8 border border-[#bbb] px-2"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
              >
                <option value="">선택</option>
                {REQUEST_CHANNEL_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {showErrors && needsChannel && channel === '' && (
            <p role="alert" className="text-[#bf2a1e]">
              요청 경로를 골라 주세요.
            </p>
          )}
          {showErrors && action === 'recall' && !recovered && (
            <p role="alert" className="text-[#bf2a1e]">
              위 확인란에 체크해 주세요.
            </p>
          )}
        </div>
      )}
    </ListDialog>
  );
}
