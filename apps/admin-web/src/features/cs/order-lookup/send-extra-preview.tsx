'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lineLabel } from './line-label';
import { useReportOrderWorkStatus } from './order-work-status';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ProductPicker } from '@/features/order/input/add-window/product-picker';
import type { AddItemPick } from '@/features/order/input/add-window/items';
import { orders } from '@/lib/api/domains/orders';
import { fulfillmentOrder } from '@/lib/api/domains/orders/fulfillment-order.client';
import { salesOrderAmendmentsClient } from '@/lib/api/domains/orders/sales-order-amendments.client';
import { CustomError } from '@/lib/api/customError';
import { orderActionClient } from './order-action-client';
import { orderActionReadinessKey } from './order-action-readiness.client';
import {
  OrderActionPanel,
  type OrderActionOutcome,
} from './order-action-panel';
import {
  parsePendingSendExtra,
  sendExtraStorageKey,
  type PendingSendExtra,
} from './send-extra-recovery';

type SourceLine = {
  id?: string;
  productName?: string;
  optionText?: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
  extraSendReason?: string | null;
  exchangeReturnLineId?: string | null;
};
type ExtraReason = 'missing' | 'damaged' | 'sample' | 'service';
type PickedLine = {
  id: string;
  name: string;
  quantity: number;
  maxQuantity?: number;
};
type Edit = {
  kind: 'send_extra';
  reason: ExtraReason;
  lines: Array<
    | { resendOfLineId: string; quantity: number }
    | { variantId: string; quantity: number }
  >;
};
type Preview = {
  kind: 'send_extra';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  token: string | null;
  effects: Array<{ text: string; tone: 'neutral' | 'gain' | 'loss' }>;
};
type Readback = {
  lineCount: number;
  boxStatus: string;
  reservedQty: number;
  requiredQty: number;
  amountState: 'unchanged' | 'changed' | 'unknown';
  verified: boolean;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RESEND = new Set<ExtraReason>(['missing', 'damaged']);

function isPreview(value: unknown): value is Preview {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<Preview>;

  return (
    item.kind === 'send_extra' &&
    typeof item.allowed === 'boolean' &&
    (item.allowed
      ? typeof item.token === 'string' && item.token.length > 0
      : item.token === null) &&
    Array.isArray(item.effects) &&
    item.effects.every((effect) => typeof effect?.text === 'string') &&
    (item.refusal === null ||
      (typeof item.refusal?.code === 'string' &&
        typeof item.refusal.message === 'string'))
  );
}

function isOutcome(value: unknown): value is OrderActionOutcome {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<OrderActionOutcome>;

  return (
    (item.state === 'unknown' && item.amendmentId === null) ||
    ((item.state === 'applied' || item.state === 'pending') &&
      typeof item.amendmentId === 'string')
  );
}

function isApplied(
  value: unknown
): value is { kind: 'send_extra'; amendmentId: string; status: string } {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as {
    kind?: unknown;
    amendmentId?: unknown;
    status?: unknown;
  };

  return (
    item.kind === 'send_extra' &&
    typeof item.amendmentId === 'string' &&
    typeof item.status === 'string'
  );
}

function refusalNextStep(code: string): string {
  switch (code) {
    case 'SEND_EXTRA_RESEND_LIMIT':
      return '수량을 남은 수량 이하로 줄이고 다시 미리보기 하세요.';
    case 'SEND_EXTRA_SOURCE_CANCELLED':
      return '이 줄은 남은 수량이 없습니다. 다른 주문 상품 줄을 고르세요.';
    case 'ORDER_EDIT_PREVIEW_STALE':
      return '입력을 유지한 채 주문·상자 상태를 다시 확인하고 영향 미리보기를 새로 하세요.';
    case 'ORDER_EDIT_NOT_PERMITTED':
      return '추가 발송 권한이 있는 주문 담당자에게 넘기세요.';
    case 'ORDER_EDIT_TARGET_NOT_IN_ORDER':
      return '이 주문에서 처음 산 상품 줄을 다시 고르세요.';
    case 'ORDER_EDIT_ORDER_CLOSED':
      return '닫힌 주문입니다. 반품·교환 진행 내역을 확인하세요.';
    default:
      return '상품매칭·출고주문·재고와 상자 상태를 확인하고 출고 담당자에게 넘기세요.';
  }
}

function serverRefusal(error: unknown): {
  code: string;
  message: string;
  definitive: boolean;
} {
  if (!(error instanceof CustomError))
    return {
      code: '',
      message: '적용 결과를 받지 못했습니다.',
      definitive: false,
    };

  const body: unknown = error.response;
  const value =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const code = typeof value.code === 'string' ? value.code : '';
  const message =
    typeof value.message === 'string' ? value.message : '요청이 거절됐습니다.';
  const definitive =
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    ![401, 408, 429].includes(error.statusCode) &&
    ![
      'ORDER_EDIT_IN_PROGRESS',
      'FULFILLMENT_COMMAND_IN_PROGRESS',
      'FULFILLMENT_IDEMPOTENCY_MISMATCH',
    ].includes(code);

  return { code, message, definitive };
}

export function SendExtraPreview({
  orderId,
  lines,
  closed,
  originalTotalAmount,
}: {
  orderId: string;
  lines: SourceLine[];
  closed: boolean;
  originalTotalAmount?: number | null;
}) {
  const queryClient = useQueryClient();
  const [reasonKind, setReasonKind] = useState<ExtraReason>('missing');
  const [picked, setPicked] = useState<PickedLine[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  // 옵션은 줄을 고른 뒤에 다 읽힐 수 있어 고를 때의 이름을 그대로 쓰지 않는다
  const pickedName = (item: PickedLine) => {
    const source = lines.find((line) => line.id === item.id);
    return source ? lineLabel(source) : item.name;
  };
  const [workReason, setWorkReason] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<PendingSendExtra | null>(null);
  const [outcome, setOutcome] = useState<OrderActionOutcome | null>(null);
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [readback, setReadback] = useState<Readback | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const requestVersion = useRef(0);
  const commandInFlight = useRef(false);
  const locked = Boolean(pending) || working || recoveryBlocked;
  const valid =
    picked.length > 0 &&
    picked.length <= 20 &&
    picked.every(
      (line) =>
        UUID.test(line.id) &&
        Number.isInteger(line.quantity) &&
        line.quantity >= 1 &&
        line.quantity <= 999 &&
        (line.maxQuantity === undefined || line.quantity <= line.maxQuantity)
    );

  useReportOrderWorkStatus(
    orderId,
    'send_extra',
    !appliedStatus &&
      (reasonKind !== 'missing' ||
        picked.length > 0 ||
        workReason.trim() !== ''),
    Boolean(pending) || recoveryBlocked
  );

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(
        sendExtraStorageKey(orderId)
      );

      const recovered = parsePendingSendExtra(stored, orderId);
      setPending(recovered);
      if (stored && !recovered) {
        setRecoveryBlocked(true);
        setError(
          '이전 작업 키를 확인할 수 없습니다. 주문 작업 기록을 수동 대조해 주세요.'
        );
      }
    } catch {
      setRecoveryBlocked(true);
      setError('작업 키를 보관할 수 없어 적용을 시작할 수 없습니다.');
    } finally {
      setRecoveryReady(true);
    }
  }, [orderId]);

  function invalidate() {
    requestVersion.current += 1;
    setPreview(null);
    setError('');
    setLoading(false);
  }

  function editOfInput(): Edit {
    return {
      kind: 'send_extra',
      reason: reasonKind,
      lines: picked.map((line) =>
        RESEND.has(reasonKind)
          ? { resendOfLineId: line.id, quantity: line.quantity }
          : { variantId: line.id, quantity: line.quantity }
      ),
    };
  }

  function addProduct(items: AddItemPick[]) {
    invalidate();
    setPickerOpen(false);
    setPicked((current) => {
      const next = [...current];
      for (const item of items) {
        if (
          next.some((line) => line.id === item.variantId) ||
          next.length >= 20
        )
          continue;
        next.push({
          id: item.variantId,
          name: `${item.name} ${item.optionText}`.trim(),
          quantity: item.quantity ?? 1,
        });
      }
      return next;
    });
  }

  async function loadPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || closed || locked || loading || !recoveryReady) return;

    const version = ++requestVersion.current;
    setLoading(true);
    setPreview(null);
    setError('');
    try {
      const response = await orderActionClient.preview(orderId, editOfInput());
      if (version !== requestVersion.current) return;
      if (!isPreview(response.data))
        throw new Error('Invalid preview response');
      setPreview(response.data);
    } catch {
      if (version === requestVersion.current)
        setError(
          '미리보기를 확인하지 못했습니다. 주문과 상자 상태를 다시 확인해 주세요.'
        );
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  async function readResult(amendmentId: string) {
    try {
      const [order, amendments] = await Promise.all([
        orders.salesOrders.getSalesOrder(orderId),
        salesOrderAmendmentsClient.listForOrder(orderId),
      ]);
      const record = amendments.find((item) => item.id === amendmentId);
      const delta = record?.deltas.find((item) => item.type === 'extra_send');
      if (
        !delta ||
        typeof delta.shipmentId !== 'string' ||
        typeof delta.fulfillmentOrderId !== 'string' ||
        !Array.isArray(delta.lines)
      ) {
        throw new Error('Extra send amendment is missing');
      }

      const lineIds = delta.lines.flatMap((item) => {
        if (typeof item !== 'object' || item === null) return [];
        const id: unknown = Reflect.get(item, 'salesOrderLineId');
        return typeof id === 'string' ? [id] : [];
      });
      const added = order.lines.filter(
        (line) =>
          line.id &&
          lineIds.includes(line.id) &&
          line.unitPrice === 0 &&
          line.totalPrice === 0
      );
      const boxes = await fulfillmentOrder.getShipments(
        delta.fulfillmentOrderId
      );
      const box = boxes.find((item) => item.id === delta.shipmentId);
      if (!box) throw new Error('Extra send box is missing');

      const amountState =
        typeof originalTotalAmount !== 'number' ||
        typeof order.totalAmount !== 'number'
          ? 'unknown'
          : order.totalAmount === originalTotalAmount
            ? 'unchanged'
            : 'changed';
      const verified =
        lineIds.length > 0 &&
        added.length === lineIds.length &&
        box.status === 'draft' &&
        amountState === 'unchanged';

      setReadback({
        lineCount: added.length,
        boxStatus: box.status,
        reservedQty: box.reservedQty,
        requiredQty: box.totalQty,
        amountState,
        verified,
      });
      void queryClient.invalidateQueries({ queryKey: ['cs'] });
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['fulfillments'] });
    } catch {
      setError(
        '편집 기록은 확인됐지만 새 주문 줄·상자·예약을 다시 읽지 못했습니다. 주문과 출고 상세를 새로 고쳐 확인하세요.'
      );
    } finally {
      void queryClient.invalidateQueries({
        queryKey: orderActionReadinessKey(orderId),
      });
    }
  }

  async function checkOutcome(command: PendingSendExtra) {
    if (commandInFlight.current) return;
    commandInFlight.current = true;
    setWorking(true);
    setError('');
    try {
      const response = await orderActionClient.outcome(
        'send_extra',
        command.orderId,
        command.key
      );
      if (!isOutcome(response.data))
        throw new Error('Invalid outcome response');
      setOutcome(response.data);
      if (response.data.state === 'applied' && response.data.amendmentId) {
        try {
          window.sessionStorage.removeItem(sendExtraStorageKey(orderId));
          setPending(null);
        } catch {
          setError(
            '작업 키를 정리하지 못했습니다. 같은 키의 결과만 다시 확인해 주세요.'
          );
        }
        await readResult(response.data.amendmentId);
      }
    } catch {
      setError(
        '결과를 확인하지 못했습니다. 같은 작업 키로 다시 확인해 주세요.'
      );
    } finally {
      commandInFlight.current = false;
      setWorking(false);
    }
  }

  async function applyPreview() {
    if (
      commandInFlight.current ||
      locked ||
      !recoveryReady ||
      !valid ||
      !preview?.allowed ||
      !preview.token ||
      !workReason.trim()
    )
      return;
    if (typeof window.crypto?.randomUUID !== 'function') {
      setError('안전한 작업 키를 만들 수 없어 적용을 시작할 수 없습니다.');
      return;
    }

    const command: PendingSendExtra = {
      orderId,
      key: window.crypto.randomUUID(),
      kind: 'send_extra',
      at: Date.now(),
    };
    const body = {
      salesOrderId: orderId,
      edit: editOfInput(),
      previewToken: preview.token,
      reason: workReason.trim(),
    };
    try {
      window.sessionStorage.setItem(
        sendExtraStorageKey(orderId),
        JSON.stringify(command)
      );
    } catch {
      setError('작업 키를 보관하지 못했습니다. 적용을 시작하지 않았습니다.');
      return;
    }

    commandInFlight.current = true;
    setPending(command);
    setOutcome(null);
    setAppliedStatus(null);
    setReadback(null);
    setPreview(null);
    setWorking(true);
    setError('');
    try {
      const response = await orderActionClient.apply(body, command.key);
      if (!isApplied(response.data)) throw new Error('Invalid apply response');
      try {
        window.sessionStorage.removeItem(sendExtraStorageKey(orderId));
        setPending(null);
      } catch {
        setError(
          '작업 키를 정리하지 못했습니다. 같은 키의 결과만 확인해 주세요.'
        );
      }
      setAppliedStatus(response.data.status);
      await readResult(response.data.amendmentId);
    } catch (caught) {
      if (caught instanceof CustomError && caught.statusCode === 409) {
        void queryClient.invalidateQueries({
          queryKey: orderActionReadinessKey(orderId),
        });
      }
      const refusal = serverRefusal(caught);
      if (refusal.definitive) {
        try {
          window.sessionStorage.removeItem(sendExtraStorageKey(orderId));
          setPending(null);
          setError(`${refusal.message} 다음: ${refusalNextStep(refusal.code)}`);
        } catch {
          setError(
            '작업 키를 정리하지 못했습니다. 같은 키의 결과를 확인해 주세요.'
          );
        }
      } else {
        setError(
          '적용 결과를 받지 못했습니다. 같은 키의 결과만 확인해 주세요.'
        );
      }
    } finally {
      commandInFlight.current = false;
      setWorking(false);
    }
  }

  return (
    <OrderActionPanel
      kind="send-extra"
      orderId={orderId}
      actionLabel="보낼 것 더하기"
      resultNotice="0원 주문 줄과 새 작성 중 상자를 만듭니다. 고객 주문내역 노출은 확인 중입니다."
      pending={Boolean(pending)}
      outcome={outcome}
      appliedStatus={appliedStatus}
      working={working}
      onCheckOutcome={() => {
        if (pending) void checkOutcome(pending);
      }}
    >
      <p className="mt-2 text-sm text-amber-900">
        누락·파손 재발송 / 무료 샘플·서비스에만 사용합니다. 새 상자는 재고가
        부족하면 덜 예약된 채 남습니다.
      </p>
      <form
        onSubmit={(event) => void loadPreview(event)}
        className="mt-3 space-y-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          보낼 사유
          <select
            value={reasonKind}
            disabled={locked}
            onChange={(event) => {
              invalidate();
              setReasonKind(event.target.value as ExtraReason);
              setPicked([]);
            }}
            className="w-full rounded-md border border-gray-300 p-2"
          >
            <option value="missing">누락 재발송</option>
            <option value="damaged">파손 재발송</option>
            <option value="sample">무료 샘플</option>
            <option value="service">무료 서비스</option>
          </select>
        </label>

        {RESEND.has(reasonKind) ? (
          <label className="flex flex-col gap-1 text-sm">
            다시 보낼 주문 상품 줄
            <select
              value=""
              disabled={locked || picked.length >= 20}
              onChange={(event) => {
                const source = lines.find(
                  (line) => line.id === event.target.value
                );
                if (
                  !source?.id ||
                  source.quantity < 1 ||
                  source.extraSendReason ||
                  source.exchangeReturnLineId ||
                  picked.some((line) => line.id === source.id)
                )
                  return;
                invalidate();
                setPicked((current) => [
                  ...current,
                  {
                    id: source.id!,
                    name: lineLabel(source),
                    quantity: 1,
                    maxQuantity: source.quantity,
                  },
                ]);
              }}
              className="w-full rounded-md border border-gray-300 p-2"
            >
              <option value="">상품 줄을 선택하세요</option>
              {lines
                .filter(
                  (line) =>
                    line.id &&
                    UUID.test(line.id) &&
                    line.quantity >= 1 &&
                    !line.extraSendReason &&
                    !line.exchangeReturnLineId
                )
                .map((line) => (
                  <option
                    key={line.id}
                    value={line.id}
                    disabled={picked.some((item) => item.id === line.id)}
                  >
                    {lineLabel(line)} · 주문 {line.quantity}개
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={locked || picked.length >= 20}
            onClick={() => setPickerOpen(true)}
          >
            상품 고르기
          </Button>
        )}

        <div className="space-y-2">
          {picked.map((line) => (
            <div
              key={line.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-gray-200 p-2 text-sm"
            >
              <span className="min-w-0 flex-1">{pickedName(line)}</span>
              <label>
                수량
                <input
                  type="number"
                  min={1}
                  max={line.maxQuantity ?? 999}
                  value={line.quantity}
                  disabled={locked}
                  onChange={(event) => {
                    invalidate();
                    const quantity = Number(event.target.value);
                    setPicked((current) =>
                      current.map((item) =>
                        item.id === line.id ? { ...item, quantity } : item
                      )
                    );
                  }}
                  className="ml-1 w-16 rounded-md border border-gray-300 p-1"
                />
              </label>
              <Button
                type="button"
                variant="outline"
                disabled={locked}
                onClick={() => {
                  invalidate();
                  setPicked((current) =>
                    current.filter((item) => item.id !== line.id)
                  );
                }}
              >
                삭제
              </Button>
            </div>
          ))}
        </div>

        <Button
          type="submit"
          variant="outline"
          disabled={!valid || closed || locked || loading || !recoveryReady}
        >
          {loading ? '확인 중…' : '영향 미리보기'}
        </Button>
      </form>

      {pickerOpen && !RESEND.has(reasonKind) && (
        <ProductPicker
          multi
          initialKeyword=""
          onPick={addProduct}
          onClose={() => setPickerOpen(false)}
        />
      )}

      <label className="mt-3 flex flex-col gap-1 text-sm">
        작업 사유
        <input
          type="text"
          value={workReason}
          disabled={locked}
          maxLength={480}
          className="w-full rounded-md border border-gray-300 p-2"
          onChange={(event) => setWorkReason(event.target.value)}
        />
      </label>

      {closed && (
        <p className="mt-2 text-sm text-gray-600">
          닫힌 주문은 새 변경을 시작할 수 없습니다.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {preview && (
        <div
          role="status"
          className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm"
        >
          <p className="font-medium">
            {preview.allowed
              ? '미리보기: 지금 할 수 있습니다'
              : '미리보기: 지금은 할 수 없습니다'}
          </p>
          {preview.refusal && (
            <>
              <p className="mt-1">{preview.refusal.message}</p>
              <p className="mt-1 text-gray-600">
                다음: {refusalNextStep(preview.refusal.code)}
              </p>
            </>
          )}
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {preview.effects.map((effect, index) => (
              <li key={index}>{effect.text}</li>
            ))}
          </ul>
          <Button
            type="button"
            className="mt-3"
            disabled={
              !preview.allowed || !preview.token || !workReason.trim() || locked
            }
            onClick={() => void applyPreview()}
          >
            {working ? '적용 중…' : '보낼 것 더하기 적용'}
          </Button>
        </div>
      )}

      {readback && (
        <div
          role="status"
          className={
            readback.verified
              ? 'mt-3 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900'
              : 'mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950'
          }
        >
          다시 읽은 주문: 이번 정정의 0원 줄 {readback.lineCount}개 · 새 상자{' '}
          {readback.boxStatus} · 예약 {readback.reservedQty}/
          {readback.requiredQty}개 · 주문 금액{' '}
          {readback.amountState === 'unchanged'
            ? '불변'
            : readback.amountState === 'changed'
              ? '변경 감지 — 확인 필요'
              : '확인 불가'}
          .
          {!readback.verified &&
            ' 정정 결과를 주문·출고 상세에서 다시 대조하세요.'}
        </div>
      )}
    </OrderActionPanel>
  );
}
