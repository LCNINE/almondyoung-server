'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lineLabel } from './line-label';
import { useReportOrderWorkStatus } from './order-work-status';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { CustomError } from '@/lib/api/customError';
import { orderActionClient } from './order-action-client';
import { orderActionReadinessKey } from './order-action-readiness.client';
import {
  OrderActionPanel,
  type OrderActionOutcome,
} from './order-action-panel';
import {
  parsePendingCancel,
  pendingCancelStorageKey,
  type CancelApplyBody,
  type CancelReason,
  type PendingCancel,
} from './cancel-recovery';

type Line = {
  id?: string;
  productName?: string;
  optionText?: string;
  quantity: number;
};
type Effect = { text: string; tone: 'neutral' | 'gain' | 'loss' };
type Preview = {
  kind: 'cancel';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  effects: Effect[];
  token: string | null;
};
type ApplyResult = { kind: 'cancel'; amendmentId: string; status: string };

const REASONS: Array<{ value: CancelReason; label: string }> = [
  { value: 'CUSTOMER_REQUEST', label: '고객 요청' },
  { value: 'OUT_OF_STOCK', label: '품절' },
  { value: 'ADMIN_REQUEST', label: '관리자 요청' },
  { value: 'OTHER', label: '기타' },
];
const SERVER_LINE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isPreview(value: unknown): value is Preview {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<Preview>;

  return (
    result.kind === 'cancel' &&
    typeof result.allowed === 'boolean' &&
    (result.allowed
      ? typeof result.token === 'string' && result.token.length > 0
      : result.token === null) &&
    Array.isArray(result.effects) &&
    result.effects.every(
      (effect) =>
        typeof effect?.text === 'string' &&
        (effect.tone === 'neutral' ||
          effect.tone === 'gain' ||
          effect.tone === 'loss')
    ) &&
    (result.refusal === null ||
      (typeof result.refusal?.code === 'string' &&
        typeof result.refusal.message === 'string'))
  );
}

function isApplyResult(value: unknown): value is ApplyResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<ApplyResult>;

  return (
    result.kind === 'cancel' &&
    typeof result.amendmentId === 'string' &&
    typeof result.status === 'string'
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

const SELLMATE_SHIPPED = 'ORDER_EDIT_SELLMATE_SHIPPED';

function refusalNextStep(code: string): string {
  switch (code) {
    case 'ORDER_EDIT_ORDER_CLOSED':
      return '닫힌 주문입니다. 반품·교환 진행 내역에서 다음 작업을 확인하세요.';
    case 'ORDER_EDIT_TARGET_NOT_IN_ORDER':
      return '현재 주문과 상품 줄을 다시 선택해 주세요.';
    case 'ORDER_EDIT_BOX_NOT_DRAFT':
    case 'ORDER_EDIT_BOX_IN_WORK':
      return '상자와 출고 상태를 확인한 뒤 출고 담당자에게 넘기세요.';
    case 'ORDER_EDIT_BLOCKED':
      return '서버 거절 사유에 맞게 상품·수량과 출고 상태를 다시 확인하세요. 해결할 수 없으면 출고 담당자에게 넘기세요.';
    case SELLMATE_SHIPPED:
      return '물건 회수는 셀메이트에서 하고, 환불은 환불 권한이 있는 관리자에게 넘기세요.';
    case 'ORDER_EDIT_NOTHING_TO_CHANGE':
      return '바뀌는 것이 없습니다. 대상과 수량을 다시 골라 주세요.';
    case 'ORDER_EDIT_NOT_PERMITTED':
      return '필요 권한을 확인하고 권한 있는 주문 담당자에게 넘기세요.';
    default:
      return '주문 상태와 작업 기록을 다시 확인한 뒤 주문 담당자에게 넘기세요.';
  }
}

function RefusalNextStep({
  code,
  paymentHref,
}: {
  code: string;
  paymentHref?: string;
}) {
  return (
    <>
      <p className="mt-1 text-gray-600">다음: {refusalNextStep(code)}</p>
      {code === SELLMATE_SHIPPED && paymentHref && (
        <Link
          href={paymentHref}
          target="_blank"
          className="mt-1 inline-block text-blue-700 underline"
        >
          결제 상세 열기
        </Link>
      )}
    </>
  );
}

function applyErrorKind(
  error: unknown
): 'stale' | 'refused' | 'auth' | 'unknown' {
  if (!(error instanceof CustomError)) return 'unknown';

  if (error.statusCode === 401) return 'auth';

  const response: unknown = error.response;
  if (typeof response !== 'object' || response === null) return 'unknown';

  const code = 'code' in response ? response.code : undefined;
  if (error.statusCode === 409 && code === 'ORDER_EDIT_PREVIEW_STALE')
    return 'stale';

  // 재시도 응답만으로 앞 요청이 미실행이었다고 단정할 수 없는 갈래다.
  if (
    error.statusCode === 408 ||
    error.statusCode === 429 ||
    code === 'ORDER_EDIT_IN_PROGRESS' ||
    code === 'FULFILLMENT_COMMAND_IN_PROGRESS' ||
    code === 'FULFILLMENT_IDEMPOTENCY_MISMATCH'
  ) {
    return 'unknown';
  }

  return error.statusCode >= 400 && error.statusCode < 500
    ? 'refused'
    : 'unknown';
}

/** 실제 주문 줄의 수량 취소 한 건만 편집 관문으로 보낸다. */
export function CancelPreview({
  orderId,
  lines,
  targetLineId,
  closed = false,
  paymentHref,
}: {
  orderId: string;
  lines: Line[];
  targetLineId?: string;
  closed?: boolean;
  /** 결제를 볼 수 있는 사람에게만 준다 */
  paymentHref?: string;
}) {
  const queryClient = useQueryClient();
  const selectableLines = (closed ? [] : lines).filter(
    (line): line is Line & { id: string } =>
      Boolean(
        line.id &&
        SERVER_LINE_ID.test(line.id) &&
        Number.isSafeInteger(line.quantity) &&
        line.quantity > 0
      )
  );
  const [lineId, setLineId] = useState(targetLineId ?? '');
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState<CancelReason>('CUSTOMER_REQUEST');
  const [reasonText, setReasonText] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<PendingCancel | null>(null);
  const [outcome, setOutcome] = useState<OrderActionOutcome | null>(null);
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [applyShipped, setApplyShipped] = useState(false);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const requestVersion = useRef(0);
  const commandInFlight = useRef(false);
  const selectedLine = selectableLines.find((line) => line.id === lineId);
  const requestedQuantity = Number(quantity);
  const validQuantity =
    selectedLine &&
    Number.isSafeInteger(requestedQuantity) &&
    requestedQuantity >= 1 &&
    requestedQuantity <= selectedLine.quantity;

  useReportOrderWorkStatus(
    orderId,
    'cancel',
    !appliedStatus &&
      (lineId !== (targetLineId ?? '') ||
        quantity !== '1' ||
        reason !== 'CUSTOMER_REQUEST' ||
        reasonText.trim() !== ''),
    Boolean(pending) || recoveryBlocked,
    working || loading
  );

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(
        pendingCancelStorageKey(orderId)
      );
      const recovered = parsePendingCancel(stored, orderId);

      setPending(recovered);
      if (stored && !recovered) {
        setRecoveryBlocked(true);
        setError(
          '이전 취소의 작업 키를 확인할 수 없습니다. 새 취소를 보내기 전에 주문 기록을 수동 대조해 주세요.'
        );
      }
    } catch {
      setRecoveryBlocked(true);
      setError(
        '이 브라우저에서 작업 키를 보관할 수 없어 취소 적용을 시작할 수 없습니다.'
      );
    } finally {
      setRecoveryReady(true);
    }
  }, [orderId]);

  function invalidate() {
    requestVersion.current += 1;
    setPreview(null);
    setApplyShipped(false);
    if (!recoveryBlocked) setError('');
    setLoading(false);
  }

  async function loadPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !selectedLine ||
      !validQuantity ||
      loading ||
      pending ||
      working ||
      recoveryBlocked ||
      !recoveryReady
    ) {
      return;
    }

    const version = ++requestVersion.current;
    setLoading(true);
    setPreview(null);
    setApplyShipped(false);
    setError('');

    try {
      const response = await orderActionClient.preview(orderId, {
        kind: 'cancel',
        cancelReason: reason,
        lines: [
          {
            salesOrderLineId: selectedLine.id,
            quantity: requestedQuantity,
          },
        ],
      });

      if (version !== requestVersion.current) return;
      if (!isPreview(response.data))
        throw new Error('Invalid preview response');
      setPreview(response.data);
    } catch {
      if (version === requestVersion.current) {
        setError(
          '미리보기를 확인하지 못했습니다. 주문 상태를 다시 확인해 주세요.'
        );
      }
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  async function checkOutcome(command: PendingCancel): Promise<void> {
    if (commandInFlight.current) return;
    commandInFlight.current = true;
    setWorking(true);
    setError('');

    try {
      const response = await orderActionClient.outcome(
        'cancel',
        command.orderId,
        command.key
      );

      if (!isOutcome(response.data))
        throw new Error('Invalid outcome response');
      setOutcome(response.data);

      if (response.data.state === 'applied') {
        try {
          window.sessionStorage.removeItem(pendingCancelStorageKey(orderId));
        } catch {
          // 다음 방문에서 같은 키로 다시 조회해도 안전하다.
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
        '결과를 확인하지 못했습니다. 같은 작업 키로 다시 결과를 확인해 주세요.'
      );
    } finally {
      commandInFlight.current = false;
      setWorking(false);
    }
  }

  async function sendApply(
    command: PendingCancel & { version: 2 }
  ): Promise<void> {
    commandInFlight.current = true;
    setWorking(true);
    setPending(command);
    setOutcome(null);
    setAppliedStatus(null);
    setPreview(null);
    setError('');

    try {
      const response = await orderActionClient.apply(command.body, command.key);

      if (!isApplyResult(response.data))
        throw new Error('Invalid apply response');
      try {
        window.sessionStorage.removeItem(pendingCancelStorageKey(orderId));
      } catch {
        // 다음 방문에서 같은 키로 결과를 다시 조회할 수 있다.
      }
      setPending(null);
      setAppliedStatus(response.data.status);
      void queryClient.invalidateQueries({ queryKey: ['cs'] });
      void queryClient.invalidateQueries({
        queryKey: orderActionReadinessKey(orderId),
      });
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    } catch (error) {
      if (error instanceof CustomError && error.statusCode === 409) {
        void queryClient.invalidateQueries({
          queryKey: orderActionReadinessKey(orderId),
        });
      }
      const errorKind = applyErrorKind(error);

      if (errorKind === 'stale' || errorKind === 'refused') {
        try {
          window.sessionStorage.removeItem(pendingCancelStorageKey(orderId));
        } catch {
          setError(
            '작업 키를 정리하지 못했습니다. 새 취소 전에 같은 키의 결과를 확인해 주세요.'
          );
          return;
        }

        setPending(null);
        setError(
          errorKind === 'stale'
            ? '미리보기 뒤 주문 상태가 바뀌었습니다. 주문을 다시 읽고 미리보기부터 진행해 주세요.'
            : error instanceof CustomError
              ? error.message
              : '취소 요청이 거절됐습니다.'
        );
        setApplyShipped(
          error instanceof CustomError &&
            error.response?.code === SELLMATE_SHIPPED
        );
        void queryClient.invalidateQueries({ queryKey: ['cs'] });
      } else if (errorKind === 'auth') {
        setError(
          error instanceof CustomError
            ? error.message
            : '다시 로그인한 뒤 같은 작업 결과를 확인해 주세요.'
        );
      } else {
        setError(
          '적용 결과를 받지 못했습니다. 새 취소를 보내지 말고 같은 키의 결과를 확인해 주세요.'
        );
      }
    } finally {
      commandInFlight.current = false;
      setWorking(false);
    }
  }

  async function applyPreview(): Promise<void> {
    if (
      commandInFlight.current ||
      pending ||
      recoveryBlocked ||
      !selectedLine ||
      !validQuantity ||
      !preview?.allowed ||
      !preview.token ||
      !reasonText.trim()
    ) {
      return;
    }

    if (typeof window.crypto?.randomUUID !== 'function') {
      setError(
        '이 브라우저에서 안전한 작업 키를 만들 수 없어 취소 적용을 시작할 수 없습니다.'
      );
      return;
    }

    const body: CancelApplyBody = {
      salesOrderId: orderId,
      edit: {
        kind: 'cancel',
        cancelReason: reason,
        lines: [
          { salesOrderLineId: selectedLine.id, quantity: requestedQuantity },
        ],
      },
      previewToken: preview.token,
      reason: reasonText.trim(),
      reasonCode: reason,
    };
    const command: PendingCancel & { version: 2 } = {
      version: 2,
      orderId,
      key: window.crypto.randomUUID(),
      body,
    };

    try {
      window.sessionStorage.setItem(
        pendingCancelStorageKey(orderId),
        JSON.stringify(command)
      );
    } catch {
      setError(
        '작업 키를 보관하지 못했습니다. 취소 적용을 시작하지 않았습니다.'
      );
      return;
    }

    await sendApply(command);
  }

  return (
    <OrderActionPanel
      kind="cancel"
      orderId={orderId}
      actionLabel="상품 취소"
      resultNotice="환불·정산 완료는 주문 상태에서 별도로 확인하세요."
      pending={Boolean(pending)}
      outcome={outcome}
      appliedStatus={appliedStatus}
      working={working}
      onCheckOutcome={() => {
        if (pending) void checkOutcome(pending);
      }}
    >
      <p className="mt-1 text-xs text-gray-500">
        이 작업은 상품 수량 취소입니다. 출고 회수(발송 취소), 송장 무효,
        셀메이트 매칭 취소와 구분해 진행하세요.
      </p>
      <p className="mt-1 text-xs text-amber-900">
        다른 탭·기기에서 같은 주문을 조작하면 중복 요청이 생길 수 있습니다. 적용
        전 주문 기록을 확인하세요.
      </p>

      <form
        onSubmit={(event) => void loadPreview(event)}
        className="mt-3 flex flex-wrap items-end gap-3"
      >
        <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
          상품
          <select
            name="cancelLineId"
            autoComplete="off"
            className="w-full min-w-0 rounded-md border border-gray-300 bg-white p-2 text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            value={lineId}
            disabled={!!targetLineId || !!pending || working || recoveryBlocked}
            onChange={(event) => {
              invalidate();
              setLineId(event.target.value);
              setQuantity('1');
            }}
          >
            <option value="">상품 선택</option>
            {selectableLines.map((line) => (
              <option key={line.id} value={line.id}>
                {lineLabel(line)} · 주문 수량 {line.quantity}개 (남은 취소 가능
                수량은 미리보기에서 확인)
              </option>
            ))}
          </select>
        </label>

        <label className="flex w-24 flex-col gap-1 text-sm">
          수량
          <input
            className="rounded-md border border-gray-300 p-2 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            type="number"
            name="cancelQuantity"
            autoComplete="off"
            inputMode="numeric"
            min={1}
            max={selectedLine?.quantity}
            step={1}
            value={quantity}
            disabled={!!pending || working || recoveryBlocked}
            onChange={(event) => {
              invalidate();
              setQuantity(event.target.value);
            }}
          />
        </label>

        <label className="flex min-w-36 flex-col gap-1 text-sm">
          사유
          <select
            name="cancelReason"
            autoComplete="off"
            className="rounded-md border border-gray-300 bg-white p-2 text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            value={reason}
            disabled={!!pending || working || recoveryBlocked}
            onChange={(event) => {
              invalidate();
              setReason(event.target.value as CancelReason);
            }}
          >
            {REASONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <Button
          type="submit"
          variant="outline"
          disabled={
            !validQuantity ||
            loading ||
            !!pending ||
            working ||
            recoveryBlocked ||
            !recoveryReady
          }
        >
          {loading ? '확인 중…' : '영향 미리보기'}
        </Button>
      </form>

      <label className="mt-3 flex flex-col gap-1 text-sm">
        작업 사유
        <input
          name="cancelReasonText"
          aria-describedby="cs-cancel-reason-help"
          autoComplete="off"
          className="w-full rounded-md border border-gray-300 p-2 focus-visible:ring-2 focus-visible:ring-primary"
          maxLength={480}
          value={reasonText}
          disabled={!!pending || working || recoveryBlocked}
          onChange={(event) => setReasonText(event.target.value)}
          placeholder="취소 사유를 입력하세요"
        />
      </label>
      <p id="cs-cancel-reason-help" className="mt-1 text-xs text-gray-500">
        고객명·연락처·주소 등 개인정보는 입력하지 마세요.
      </p>

      {selectableLines.length === 0 && (
        <p className="mt-3 text-sm text-gray-600">
          {closed
            ? '이미 닫힌 주문입니다. 새 상품 취소는 할 수 없습니다. 이전 작업 결과 확인은 계속 사용할 수 있습니다.'
            : '취소 미리보기에 사용할 상품 정보가 없습니다.'}
        </p>
      )}
      <div aria-live="polite" aria-atomic="true">
        {loading && (
          <p className="mt-3 text-sm text-gray-600">미리보기를 확인하는 중…</p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {applyShipped && (
        <div className="text-sm">
          <RefusalNextStep code={SELLMATE_SHIPPED} paymentHref={paymentHref} />
        </div>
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
              <RefusalNextStep
                code={preview.refusal.code}
                paymentHref={paymentHref}
              />
            </>
          )}
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {preview.effects.map((effect, index) => (
              <li key={index}>{effect.text}</li>
            ))}
          </ul>
          <p className="mt-3 text-amber-900">
            미리보기 뒤 주문 상태가 바뀌면 적용이 거절될 수 있습니다. 선택
            상품·수량·사유·영향을 확인해 주세요.
          </p>
          <Button
            type="button"
            disabled={
              !preview.allowed ||
              !preview.token ||
              !reasonText.trim() ||
              !recoveryReady ||
              recoveryBlocked ||
              !!pending ||
              working
            }
            onClick={() => void applyPreview()}
            className="mt-3"
          >
            {working ? '적용 중…' : '선택 상품 취소 적용'}
          </Button>
        </div>
      )}
    </OrderActionPanel>
  );
}
