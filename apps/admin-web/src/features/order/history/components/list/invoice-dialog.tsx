'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { carrierLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { waybillErrorMessage } from '@/features/order/fulfillments/detail/stuck-waybill';
import { parseServerError } from '@/lib/api/server-error';
import {
  isWaybillIssued,
  useRegisterManualWaybill,
  WAYBILL_LIVE_CARRIERS,
} from '@/lib/services/orders';
import type { WorkRow } from '../../utils/work-rows';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';

/** 진행현황의 송장입력을 눌러 여는 창 */
export function InvoiceDialog({
  row,
  onClose,
}: {
  row: WorkRow;
  onClose: () => void;
}) {
  const [box] = useState(row.box);
  const [carrier, setCarrier] = useState(WAYBILL_LIVE_CARRIERS[0]);
  const [trackingNo, setTrackingNo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  // 응답을 못 받은 요청을 같은 키로 다시 보내면 송장이 두 장 생기지 않는다
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [unanswered, setUnanswered] = useState(false);
  const register = useRegisterManualWaybill();
  const queryClient = useQueryClient();
  const waybill = box?.waybill;

  const submit = async () => {
    if (!box) {
      return;
    }

    if (!trackingNo.trim()) {
      setProblem('송장번호를 입력해 주세요.');

      return;
    }

    setProblem(null);

    try {
      const result = await register.mutateAsync({
        shipmentId: box.shipmentId,
        data: {
          carrier,
          expectedManifestVersion: box.manifestVersion,
          trackingNo: trackingNo.trim(),
        },
        idempotencyKey: key,
      });

      if (!isWaybillIssued(result.status)) {
        setUnanswered(true);
        setProblem(
          '아직 등록이 끝나지 않았습니다. 다시 눌러도 한 번만 처리됩니다.'
        );

        return;
      }

      toast.success('송장번호를 등록했습니다.');
      onClose();
    } catch (error) {
      const { status } = parseServerError(error);
      const noAnswer = status === null || status >= 500;

      setUnanswered(noAnswer);
      setProblem(
        noAnswer
          ? '응답을 받지 못했습니다. 다시 눌러도 한 번만 처리됩니다.'
          : waybillErrorMessage(error, '송장번호를 등록하지 못했습니다.')
      );

      if (!noAnswer) {
        setKey(crypto.randomUUID());
      }
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    }
  };

  return (
    <ListDialog
      title="송장번호 매칭"
      className="sm:max-w-[420px]"
      locked={register.isPending}
      onClose={onClose}
      footer={
        <>
          {!waybill && (
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              disabled={register.isPending || !box}
              onClick={() => void submit()}
            >
              {register.isPending ? '처리 중' : '확인'}
            </button>
          )}
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={register.isPending}
            onClick={onClose}
          >
            창닫기
          </button>
        </>
      }
    >
      {waybill ? (
        <div className="space-y-2 py-2">
          <p>
            {carrierLabel(waybill.carrier)} <b>{waybill.trackingNo ?? '-'}</b>
          </p>
          <p>
            이미 송장이 있습니다. 바꾸려면 선택된 항목을에서 송장삭제를 먼저 해
            주세요.
          </p>
        </div>
      ) : !box ? (
        <p className="py-2">아직 상자가 없어 송장을 넣을 수 없습니다.</p>
      ) : (
        <div className="flex flex-col gap-2 py-2">
          <select
            aria-label="택배사"
            className={LIST_INPUT}
            value={carrier}
            disabled={register.isPending || unanswered}
            onChange={(e) =>
              setCarrier(
                WAYBILL_LIVE_CARRIERS.find((c) => c === e.target.value) ??
                  carrier
              )
            }
          >
            {WAYBILL_LIVE_CARRIERS.map((c) => (
              <option key={c} value={c}>
                {carrierLabel(c)}
              </option>
            ))}
          </select>
          <input
            autoFocus
            aria-label="송장번호"
            className={LIST_INPUT}
            value={trackingNo}
            disabled={register.isPending || unanswered}
            onChange={(e) => setTrackingNo(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
        </div>
      )}
      {problem && (
        <p role="alert" className="text-[#c20000]">
          {problem}
        </p>
      )}
    </ListDialog>
  );
}
