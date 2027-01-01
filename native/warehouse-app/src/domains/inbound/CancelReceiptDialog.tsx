import { useId, useRef, useState } from 'react';
import { errorMessage } from '../../core/data/errorMessage';
import { ApiError } from '../../core/data/httpClient';
import { preventScanEnterActivation } from '../../core/hardware/scan/hidScanBoundary';
import { useScanBurst } from '../../core/hardware/scan/useScanBurst';
import { workSummary } from '../../core/operations/pendingWork';
import { WorkArea } from '../../core/operations/WorkBoundary';
import { useWorkPermissions } from '../../core/operations/useWorkCapabilities';
import { FormRow, StockWindow, useFocusBack } from '../../stock/StockWindow';
import '../../stock/stock.css';
import {
  cancelBlockMessage,
  cancelLimit,
  cancelLimitText,
  canCancelQuantity,
  receiptItemName,
} from './cancelReceipt';
import { useCancelInbound, useCancelPurchaseOrderReceipt } from './mutations';
import { receiptFeedback } from './receiptFeedback';
import {
  isReceiptMoved,
  ReceiptStateError,
  type ReceiptCancelReservations,
  type ReceiptLineState,
} from './receiptState';
import type { ReceiptSource } from './types';
import { useReceiptReconciliation } from './useReceiptReconciliation';

/** 취소됐으면 토스트에 띄울 이름과 수량, 못 했으면 화면에 남길 안내 */
export type CancelReceiptOutcome =
  { ok: true; detail: string } | { ok: false; notice: string };

export interface CancelReceiptTarget {
  lineId: string;
  /** 옛 서버의 입출고 목록은 보내지 않는다 */
  source?: ReceiptSource;
  skuName: string;
  /** 상품명과 옵션명을 따로 아는 화면만 준다 */
  groupName?: string | null;
}

/** 작업자가 할 일까지 담긴 서버 문구 */
const SHOWN_AS_SAID = [
  '취소할 수 있는 수량은',
  '이 입고는 다른 창고로 옮겨졌어요',
  '입고 수량이나 창고가 바뀌었어요',
];

const readErrorText = (error: Error) =>
  isReceiptMoved(error)
    ? '이 입고는 다른 창고로 옮겨졌어요. 창을 닫고 목록을 새로 확인해 주세요.'
    : receiptFeedback(error, 'inbound');

function failureText(error: unknown): string {
  if (error instanceof ReceiptStateError) {
    return error.message;
  }

  if (error instanceof ApiError) {
    const said = error.serverMessage ?? '';

    if (SHOWN_AS_SAID.some((start) => said.startsWith(start))) {
      return said;
    }
  }

  return errorMessage(error, 'inbound-cancel');
}

function HeldNote({ missingQty, heldBy }: ReceiptCancelReservations) {
  return (
    <>
      <div className="wtext">
        출고 준비 중인 주문이 이 재고를 잡고 있어 취소할 수 없어요. 관리자에게
        아래 주문의 송장을 취소하고 출고 배치에서 빼 달라고 한 뒤 다시 확인을
        눌러 주세요.
      </div>
      <div className="wnotes">
        {heldBy.map(({ orderNo, quantity }, index) => (
          <div key={`${orderNo}:${index}`}>
            {`${orderNo ? `주문 ${orderNo}` : '주문번호를 모르는 주문'} · ${quantity}개`}
          </div>
        ))}
        {heldBy.length === 0 && <div>{missingQty}개</div>}
      </div>
    </>
  );
}

function CancelReceiptContent({
  target,
  warehouseId,
  onClose,
  onFinished,
}: {
  target: CancelReceiptTarget;
  warehouseId: string;
  onClose: () => void;
  /** 취소됐거나 실패했다. 화면은 목록을 다시 읽는다. */
  onFinished: (outcome: CancelReceiptOutcome) => void;
}) {
  const id = useId();
  const direct = useCancelInbound();
  const po = useCancelPurchaseOrderReceipt();
  const permissions = useWorkPermissions();
  const allowed = permissions.data?.inboundShipmentOperate === true;
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 다시 읽거나 보내는 동안에도 작업자가 보고 정한 내용을 그대로 둔다
  const [state, setState] = useState<ReceiptLineState | null>(null);
  const receipt = useReceiptReconciliation({
    lineId: target.lineId,
    warehouseId,
    expectedSource: target.source,
  });
  useFocusBack();

  if (!busy && receipt.state && receipt.state !== state) {
    setState(receipt.state);
  }

  const source = target.source ?? state?.source;
  const limit = state && cancelLimit(state);
  const reservations = state?.cancelReservations;
  const held =
    limit?.max === 0 && reservations && reservations.missingQty > 0
      ? reservations
      : null;
  const text =
    limit?.wholeOnly || draft === null ? String(limit?.max ?? '') : draft;
  const beforeScan = useScanBurst(text);
  const quantity = /^\d+$/.test(text.trim()) ? Number(text) : null;
  const valid =
    limit !== null && quantity !== null && canCancelQuantity(limit, quantity);
  const readError = busy ? null : receipt.error;
  const fullName = receiptItemName(target);

  const waiting =
    reservations && reservations.orderCount > 0 ? reservations : null;
  // 서버는 가장 많이 취소할 때의 주문을 센다
  const waitingAtMost =
    quantity !== limit?.max || (waiting?.missingQty ?? 0) > 0;

  let blocked: string | null = null;

  if (permissions.isError && !permissions.data) {
    blocked =
      '입고 취소 권한을 확인하지 못했어요. 연결을 확인하고 다시 열어 주세요.';
  } else if (permissions.data && !allowed) {
    blocked = '입고를 취소할 권한이 없어요. 관리자에게 요청해 주세요.';
  } else if (source === 'inbound_shipment') {
    blocked = '상자로 받은 입고라 상자째 취소해야 해요.';
  } else if (state && limit?.max === 0 && !held) {
    blocked = cancelBlockMessage(state);
  }

  const canRecheck = !blocked && (readError !== null || held !== null);
  const showForm = !blocked && !held && state !== null;

  async function confirm() {
    if (
      busyRef.current ||
      !allowed ||
      !receipt.ready ||
      !valid ||
      quantity === null
    ) {
      return;
    }

    busyRef.current = true;
    const seen = reservations;
    setBusy(true);
    setNotice(null);
    setDraft(text);

    try {
      const latest = await receipt.refresh();

      if (!canCancelQuantity(cancelLimit(latest), quantity)) {
        setNotice(
          '그사이 취소할 수 있는 수량이 바뀌었어요. 수량을 확인해 주세요.'
        );

        return;
      }

      const now = latest.cancelReservations;

      if (
        now?.orderCount !== seen?.orderCount ||
        now?.quantity !== seen?.quantity ||
        now?.missingQty !== seen?.missingQty
      ) {
        setNotice(
          '이 재고를 잡은 주문이 바뀌었어요. 바뀐 내용을 확인하고 다시 눌러 주세요.'
        );

        return;
      }

      const request = {
        quantity,
        expectedWarehouseId: warehouseId,
        idempotencyKey,
        summary: workSummary([{ name: fullName, quantity }]),
      };
      let canceled = quantity;

      if (latest.source === 'purchase_order') {
        const result = await po.mutateAsync({
          receiptLineId: latest.lineId,
          ...request,
        });
        canceled = result.quantity;
      } else {
        await direct.mutateAsync({ lineId: latest.lineId, ...request });
      }

      if (canceled !== quantity) {
        onFinished({
          ok: false,
          notice: `${quantity}개를 취소하려 했는데 ${canceled}개가 취소됐어요. 입고 수량을 확인해 주세요`,
        });

        return;
      }

      onFinished({
        ok: true,
        detail: `${target.groupName || target.skuName} ${quantity}개`,
      });
    } catch (error) {
      onFinished({ ok: false, notice: failureText(error) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const close = () => {
    if (!busyRef.current) {
      onClose();
    }
  };

  return (
    <StockWindow
      title="입고 취소"
      size="w1"
      trapTab
      onClose={close}
      error={
        blocked
          ? undefined
          : readError
            ? readErrorText(readError)
            : showForm
              ? (notice ?? undefined)
              : undefined
      }
      footer={
        <>
          <button
            type="button"
            className="btn"
            autoFocus
            disabled={busy}
            onClick={close}
          >
            닫기
          </button>
          {canRecheck && (
            <button
              type="button"
              className="btn"
              onClick={() => void receipt.refresh().catch(() => {})}
            >
              다시 확인
            </button>
          )}
          {showForm && !canRecheck && (
            <button
              type="button"
              className="btn soft-red"
              disabled={busy || !allowed || !receipt.ready || !valid}
              onClick={() => void confirm()}
            >
              취소하기
            </button>
          )}
        </>
      }
    >
      {blocked && <div className="wtext">{blocked}</div>}
      {!blocked && held && <HeldNote {...held} />}
      {!blocked && !state && !readError && (
        <div className="wtext" role="status">
          입고 상태를 확인하고 있어요.
        </div>
      )}
      {showForm && (
        <>
          <div className="wbox qtybox">
            <FormRow label="상품명">
              <span className="wval">{fullName}</span>
            </FormRow>
            <FormRow label="입고 수량">
              <span className="wval">
                {state.quantity - state.canceledQty}개
              </span>
            </FormRow>
            <FormRow label={<label htmlFor={id}>취소할 수량</label>}>
              <input
                id={id}
                className="qty"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                aria-describedby={`${id}-limit`}
                aria-invalid={!valid}
                disabled={busy || limit?.wholeOnly}
                value={text}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) {
                    return;
                  }

                  // 빠르게 친 수량일 수도 있어 되돌리지 않고 다시 적게 한다
                  if (beforeScan(e) !== null) {
                    setDraft('');
                    setNotice(
                      '수량이 바코드처럼 들어왔어요. 수량을 다시 적어 주세요.'
                    );
                  }
                }}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setNotice(null);
                }}
              />
              <span className="wval">개</span>
              <span
                id={`${id}-limit`}
                className={valid ? 'hint' : 'hint bad'}
                aria-live="polite"
              >
                {cancelLimitText(state)}
              </span>
            </FormRow>
          </div>
          {(source === 'purchase_order' || waiting) && (
            <div className="wnotes">
              {source === 'purchase_order' && (
                <div>취소한 수량은 발주에서 미입고로 돌아가요</div>
              )}
              {waiting && (
                <div>
                  {`이 재고를 잡아 둔 주문 ${waitingAtMost ? '최대 ' : ''}${waiting.orderCount}건(${waiting.quantity}개)은 다시 재고를 기다려요`}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </StockWindow>
  );
}

/** 입고 줄 하나를 취소한다. 입출고 목록, 입고내역, 적치 대기, 간편 입고가 같은 창을 쓴다. */
export function CancelReceiptDialog(
  props: Parameters<typeof CancelReceiptContent>[0]
) {
  return (
    <WorkArea kind="inbound">
      <div
        className="stock-app fixed inset-0 z-50 min-h-0 bg-transparent"
        onKeyDown={(event) => preventScanEnterActivation(event.nativeEvent)}
      >
        <CancelReceiptContent {...props} />
      </div>
    </WorkArea>
  );
}
