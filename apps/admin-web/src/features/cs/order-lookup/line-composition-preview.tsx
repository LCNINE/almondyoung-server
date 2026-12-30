'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lineLabel } from './line-label';
import { useReportOrderWorkStatus } from './order-work-status';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { CustomError } from '@/lib/api/customError';
import {
  PickedSkuList,
  SkuSearchPanel,
} from '@/features/order/line-composition/components/sku-composition-picker';
import {
  addPicked,
  removePicked,
  setPickedQuantity,
  toCompositionItems,
  type PickedSku,
} from '@/features/order/line-composition/picked-skus';
import { orderActionClient } from './order-action-client';
import { orderActionReadinessKey } from './order-action-readiness.client';
import {
  OrderActionPanel,
  type OrderActionOutcome,
} from './order-action-panel';
import {
  lineCompositionStorageKey,
  parsePendingLineComposition,
  serializePendingLineComposition,
  type PendingLineComposition,
} from './line-composition-recovery';

type Line = {
  id?: string;
  productName?: string;
  optionText?: string;
  quantity: number;
};
type Edit = {
  kind: 'line_composition';
  salesOrderLineId: string;
  items: Array<{ skuId: string; qtyPerUnit: number }>;
};
type Preview = {
  kind: 'line_composition';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  effects: Array<{ text: string; tone: 'neutral' | 'gain' | 'loss' }>;
  token: string | null;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isPreview(value: unknown): value is Preview {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<Preview>;

  return (
    result.kind === 'line_composition' &&
    typeof result.allowed === 'boolean' &&
    (result.allowed
      ? typeof result.token === 'string' && result.token.length > 0
      : result.token === null) &&
    Array.isArray(result.effects) &&
    result.effects.every(
      (effect) =>
        typeof effect?.text === 'string' &&
        ['neutral', 'gain', 'loss'].includes(effect.tone)
    ) &&
    (result.refusal === null ||
      (typeof result.refusal?.code === 'string' &&
        typeof result.refusal.message === 'string'))
  );
}

function isOutcome(value: unknown): value is OrderActionOutcome {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<OrderActionOutcome>;

  return (
    (result.state === 'unknown' && result.amendmentId === null) ||
    ((result.state === 'pending' || result.state === 'applied') &&
      typeof result.amendmentId === 'string' &&
      result.amendmentId.length > 0)
  );
}

function isApplyResult(
  value: unknown
): value is { kind: 'line_composition'; amendmentId: string; status: string } {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as {
    kind?: unknown;
    amendmentId?: unknown;
    status?: unknown;
  };

  return (
    result.kind === 'line_composition' &&
    typeof result.amendmentId === 'string' &&
    typeof result.status === 'string'
  );
}

function refusalNextStep(code: string): string {
  switch (code) {
    case 'ORDER_EDIT_BOX_DISPATCHED':
      return '배송 상태를 확인하고, 받은 상품은 반품·교환이 되는지 확인하세요. 아직 창고에 있으면 출고 담당자에게 알리세요.';
    case 'ORDER_EDIT_BOX_UNAVAILABLE':
      return '상자 작업 기록을 확인하고 출고 담당자에게 넘기세요.';
    case 'ORDER_EDIT_BOX_NOT_DRAFT':
    case 'ORDER_EDIT_BOX_IN_WORK':
    case 'LINE_BOX_NOT_DRAFT':
      return '출고 준비에서 해당 상자를 작성 중으로 되돌릴 수 있는지 확인하고 출고 담당자에게 넘기세요.';
    case 'ORDER_EDIT_BLOCKED':
    case 'DROP_SHIP_NOT_SUPPORTED':
      return '입점사 상자와 출고 경로를 확인하고 출고 담당자에게 넘기세요.';
    case 'ORDER_EDIT_PREVIEW_STALE':
    case 'SHIPMENT_COMPONENT_CHANGED_RETRY':
      return '입력을 유지한 채 주문·상자 상태를 다시 확인하고 영향 미리보기를 새로 하세요.';
    case 'ORDER_EDIT_NOT_PERMITTED':
      return '상품매칭 권한이 있는 주문 담당자에게 넘기세요.';
    case 'ORDER_EDIT_NOTHING_TO_CHANGE':
      return '이미 같은 구성입니다. 다른 SKU나 수량을 선택하세요.';
    case 'ORDER_EDIT_ORDER_CLOSED':
      return '닫힌 주문입니다. 반품·교환 진행 내역을 확인하세요.';
    default:
      return '주문과 출고 상태를 확인한 뒤 주문 담당자에게 넘기세요.';
  }
}

function serverRefusal(error: unknown): {
  code: string;
  message: string;
  definitive: boolean;
} {
  if (!(error instanceof CustomError)) {
    return {
      code: '',
      message: '적용 결과를 받지 못했습니다.',
      definitive: false,
    };
  }

  const body: unknown = error.response;
  const response =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const code = typeof response.code === 'string' ? response.code : '';
  let message =
    typeof response.message === 'string'
      ? response.message
      : '요청이 거절됐습니다.';
  let displayCode = code;
  if (code === 'LINE_BOX_NOT_DRAFT') {
    const details = response.details;
    const boxes =
      typeof details === 'object' && details !== null && 'boxes' in details
        ? details.boxes
        : undefined;
    if (
      Array.isArray(boxes) &&
      boxes.some(
        (box: unknown) =>
          typeof box === 'object' &&
          box !== null &&
          'status' in box &&
          ['shipped', 'in_transit', 'delivered'].includes(String(box.status))
      )
    ) {
      displayCode = 'ORDER_EDIT_BOX_DISPATCHED';
      message = '이미 나간 상자에 담겨 있어 바꿀 수 없습니다.';
    } else if (
      Array.isArray(boxes) &&
      boxes.some(
        (box: unknown) =>
          typeof box === 'object' &&
          box !== null &&
          'status' in box &&
          ['failed', 'recovery_required'].includes(String(box.status))
      )
    ) {
      displayCode = 'ORDER_EDIT_BOX_UNAVAILABLE';
      message = '상자가 실패했거나 복구 중이라 바꿀 수 없습니다.';
    }
  }
  const status = error.statusCode;
  const definitive =
    status >= 400 &&
    status < 500 &&
    ![401, 408, 429].includes(status) &&
    ![
      'ORDER_EDIT_IN_PROGRESS',
      'FULFILLMENT_COMMAND_IN_PROGRESS',
      'FULFILLMENT_IDEMPOTENCY_MISMATCH',
    ].includes(code);

  return { code: displayCode, message, definitive };
}

export function LineCompositionPreview({
  orderId,
  lines,
  targetLineId,
  closed,
}: {
  orderId: string;
  lines: Line[];
  targetLineId?: string;
  closed: boolean;
}) {
  const queryClient = useQueryClient();
  const [lineId, setLineId] = useState(() => {
    const selectable = lines.filter((line) => line.id && UUID.test(line.id));
    if (targetLineId && selectable.some((line) => line.id === targetLineId))
      return targetLineId;
    return selectable.length === 1 ? (selectable[0].id ?? '') : '';
  });
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<PickedSku[]>([]);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<PendingLineComposition | null>(null);
  const [outcome, setOutcome] = useState<OrderActionOutcome | null>(null);
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const requestVersion = useRef(0);
  const commandInFlight = useRef(false);
  const locked = Boolean(pending) || working || recoveryBlocked;
  const valid = UUID.test(lineId) && picked.length > 0 && picked.length <= 50;

  useReportOrderWorkStatus(
    orderId,
    'line_composition',
    !appliedStatus &&
      (query.trim() !== '' || picked.length > 0 || reason.trim() !== ''),
    Boolean(pending) || recoveryBlocked,
    working || loading
  );

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(
        lineCompositionStorageKey(orderId)
      );
      const recovered = parsePendingLineComposition(stored, orderId);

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
    setLoading(false);
    setError('');
  }

  function editOfInput(): Edit {
    return {
      kind: 'line_composition',
      salesOrderLineId: lineId,
      items: toCompositionItems(picked),
    };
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
      if (version === requestVersion.current) {
        setError(
          '미리보기를 확인하지 못했습니다. 주문과 상자 상태를 다시 확인해 주세요.'
        );
      }
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  async function checkOutcome(command: PendingLineComposition) {
    if (commandInFlight.current) return;
    commandInFlight.current = true;
    setWorking(true);
    setError('');

    try {
      const response = await orderActionClient.outcome(
        'line_composition',
        command.orderId,
        command.key
      );
      if (!isOutcome(response.data))
        throw new Error('Invalid outcome response');

      setOutcome(response.data);
      if (response.data.state === 'applied') {
        try {
          window.sessionStorage.removeItem(lineCompositionStorageKey(orderId));
        } catch {
          // A retained key only permits read-only outcome lookup.
        }
        setPending(null);
        setPreview(null);
        void queryClient.invalidateQueries({ queryKey: ['cs'] });
        void queryClient.invalidateQueries({
          queryKey: orderActionReadinessKey(orderId),
        });
        void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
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
      !reason.trim()
    )
      return;

    if (typeof window.crypto?.randomUUID !== 'function') {
      setError('안전한 작업 키를 만들 수 없어 적용을 시작할 수 없습니다.');
      return;
    }

    const command: PendingLineComposition = {
      orderId,
      key: window.crypto.randomUUID(),
      kind: 'line_composition',
      at: Date.now(),
    };
    const body = {
      salesOrderId: orderId,
      edit: editOfInput(),
      previewToken: preview.token,
      reason: reason.trim(),
    };

    try {
      window.sessionStorage.setItem(
        lineCompositionStorageKey(orderId),
        serializePendingLineComposition(command)
      );
    } catch {
      setError('작업 키를 보관하지 못했습니다. 적용을 시작하지 않았습니다.');
      return;
    }

    commandInFlight.current = true;
    setPending(command);
    setOutcome(null);
    setAppliedStatus(null);
    setPreview(null);
    setWorking(true);
    setError('');

    try {
      const response = await orderActionClient.apply(body, command.key);
      if (!isApplyResult(response.data))
        throw new Error('Invalid apply response');

      try {
        window.sessionStorage.removeItem(lineCompositionStorageKey(orderId));
      } catch {
        // The same key remains available for outcome lookup after navigation.
      }
      setPending(null);
      setAppliedStatus(response.data.status);
      void queryClient.invalidateQueries({ queryKey: ['cs'] });
      void queryClient.invalidateQueries({
        queryKey: orderActionReadinessKey(orderId),
      });
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    } catch (caught) {
      if (caught instanceof CustomError && caught.statusCode === 409) {
        void queryClient.invalidateQueries({
          queryKey: orderActionReadinessKey(orderId),
        });
      }
      const refusal = serverRefusal(caught);
      if (refusal.definitive) {
        try {
          window.sessionStorage.removeItem(lineCompositionStorageKey(orderId));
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
      kind="line-composition"
      orderId={orderId}
      actionLabel="상품 바꾸기"
      resultNotice="주문 옵션명·고객 주문내역은 그대로, 보낼 SKU 구성만 바뀜."
      pending={Boolean(pending)}
      outcome={outcome}
      appliedStatus={appliedStatus}
      working={working}
      onCheckOutcome={() => {
        if (pending) void checkOutcome(pending);
      }}
    >
      <p className="mt-2 text-sm text-amber-900">
        금액 차이는 이 작업에서 정산하지 않음.
      </p>
      <p className="mt-1 text-xs text-gray-700">
        작성 중 상자의 보낼 재고상품과 예약이 바뀝니다. 새 SKU가 부족하면 가능한
        만큼만 예약될 수 있습니다. 적용 뒤 출고 상세에서 부족 수량을 확인하고
        입고 뒤 배정하세요.
      </p>

      <form
        onSubmit={(event) => void loadPreview(event)}
        className="mt-3 space-y-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          바꿀 주문 상품 줄
          <select
            value={lineId}
            disabled={!!targetLineId || locked}
            onChange={(event) => {
              invalidate();
              setLineId(event.target.value);
            }}
            className="w-full rounded-md border border-gray-300 p-2"
          >
            <option value="">상품 줄을 선택하세요</option>
            {lines
              .filter((line) => line.id && UUID.test(line.id))
              .map((line) => (
                <option key={line.id} value={line.id}>
                  {lineLabel(line)} · {line.quantity}개
                </option>
              ))}
          </select>
        </label>

        {!locked && (
          <>
            <SkuSearchPanel
              query={query}
              onQueryChange={(value) => {
                invalidate();
                setQuery(value);
              }}
              picked={picked}
              onAdd={(sku) => {
                invalidate();
                const result = addPicked(picked, sku);
                if (result.ok) setPicked(result.list);
              }}
            />
            <PickedSkuList
              value={picked}
              emptyText="바꿔 보낼 재고상품을 선택하세요."
              onRemove={(skuId) => {
                invalidate();
                setPicked((current) => removePicked(current, skuId));
              }}
              onQuantityChange={(skuId, value) => {
                invalidate();
                setPicked((current) =>
                  setPickedQuantity(current, skuId, value)
                );
              }}
            />
          </>
        )}

        <Button
          type="submit"
          variant="outline"
          disabled={!valid || closed || locked || loading || !recoveryReady}
        >
          {loading ? '확인 중…' : '영향 미리보기'}
        </Button>
      </form>

      <label className="mt-3 flex flex-col gap-1 text-sm">
        작업 사유
        <input
          type="text"
          value={reason}
          disabled={locked}
          maxLength={480}
          className="w-full rounded-md border border-gray-300 p-2"
          onChange={(event) => setReason(event.target.value)}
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
              !preview.allowed || !preview.token || !reason.trim() || locked
            }
            onClick={() => void applyPreview()}
          >
            {working ? '적용 중…' : '상품 구성 적용'}
          </Button>
        </div>
      )}
    </OrderActionPanel>
  );
}
