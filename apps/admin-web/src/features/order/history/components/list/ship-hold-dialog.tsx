'use client';

import { useState } from 'react';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { useShipHold } from '@/lib/services/orders';
import { isSentRow, isShipHeldRow, type WorkRow } from '../../utils/work-rows';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';

const INDEFINITE_YEAR = '9999';

export function shipHoldUntilText(until: string) {
  return until.startsWith(INDEFINITE_YEAR)
    ? '무기한'
    : `${new Date(until).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })} 0시부터 다시 출고 준비에 표시됩니다`;
}

export function ShipHoldDialog({
  release,
  rows,
  onClose,
  onDone,
}: {
  release: boolean;
  rows: WorkRow[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const shipHold = useShipHold();
  const tomorrow = dayjs().add(1, 'day').format('YYYY-MM-DD');
  const [indefinite, setIndefinite] = useState(true);
  const [until, setUntil] = useState(tomorrow);
  const [memo, setMemo] = useState('');
  const [running, setRunning] = useState(false);
  const [boxes] = useState(() => {
    const byId = new Map<
      string,
      { shipmentId: string; orderNo: string; until: string | null }
    >();

    for (const row of rows) {
      if (
        row.box &&
        !row.box.supplierBox &&
        !isSentRow(row) &&
        isShipHeldRow(row) === release
      ) {
        byId.set(row.box.shipmentId, {
          shipmentId: row.box.shipmentId,
          orderNo: row.orderNo,
          until: row.box.shipHoldUntil,
        });
      }
    }

    return [...byId.values()];
  });

  const submit = async () => {
    setRunning(true);
    const failed: string[] = [];

    for (const box of boxes) {
      try {
        await shipHold.mutateAsync({
          shipmentId: box.shipmentId,
          release,
          reason: memo.trim() || (release ? '발송보류 해지' : '발송보류'),
          until: release || indefinite ? undefined : until,
        });
      } catch (error) {
        failed.push(`#${box.orderNo} ${getServerDenyMessage(error)}`);
      }
    }

    setRunning(false);

    if (failed.length > 0) {
      toast.error(failed.join('\n'));
    } else {
      toast.success(
        release ? '발송보류를 해지했어요.' : '발송보류를 걸었어요.'
      );
    }

    onDone?.();
    onClose();
  };

  return (
    <ListDialog
      title={release ? '발송보류 해지' : '발송보류'}
      onClose={onClose}
      locked={running}
      className="sm:max-w-[560px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={running || boxes.length === 0}
            onClick={() => void submit()}
          >
            확인
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={running}
            onClick={onClose}
          >
            취소
          </button>
        </>
      }
    >
      <p className="mb-2 font-bold">
        {boxes.length === 0
          ? release
            ? '선택한 주문 중 발송보류 중인 상자가 없어요.'
            : '선택한 주문 중 보류할 수 있는 미발송 상자가 없어요.'
          : `상자 ${boxes.length}개를 ${release ? '보류 해지해요' : '발송보류해요'}.`}
      </p>
      <table className={LIST_TABLE}>
        <tbody>
          {release ? (
            boxes.map((box) => (
              <tr key={box.shipmentId}>
                <th className="w-[120px]">#{box.orderNo}</th>
                <td>보류 중 · {box.until && shipHoldUntilText(box.until)}</td>
              </tr>
            ))
          ) : (
            <tr>
              <th className="w-[120px]">발송보류</th>
              <td className="space-y-1.5">
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    checked={indefinite}
                    onChange={() => setIndefinite(true)}
                  />
                  무기한 보류
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    checked={!indefinite}
                    onChange={() => setIndefinite(false)}
                  />
                  <input
                    type="date"
                    aria-label="발송할 날"
                    className={LIST_INPUT}
                    min={tomorrow}
                    value={until}
                    onFocus={() => setIndefinite(false)}
                    onChange={(e) => setUntil(e.target.value || tomorrow)}
                  />
                  0시부터 다시 출고 준비에 표시됩니다.
                </label>
              </td>
            </tr>
          )}
          <tr>
            <th className="w-[120px]">메모</th>
            <td>
              <input
                aria-label="메모"
                className={`${LIST_INPUT} w-full`}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}
