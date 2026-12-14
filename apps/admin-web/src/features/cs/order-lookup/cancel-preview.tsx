'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { Button } from '@/components/ui/button';
import { client } from '@/lib/api/client';
import {
  parsePendingCancel,
  pendingCancelStorageKey,
  type CancelApplyBody,
  type CancelReason,
  type PendingCancel,
} from './cancel-recovery';

type Line = { id?: string; productName?: string; quantity: number };
type Effect = { text: string; tone: 'neutral' | 'gain' | 'loss' };
type Preview = {
  kind: 'cancel';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  effects: Effect[];
  token: string | null;
};
type ApplyResult = { kind: 'cancel'; amendmentId: string; status: string };
type Outcome = {
  state: 'unknown' | 'pending' | 'applied';
  amendmentId: string | null;
};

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

function isOutcome(value: unknown): value is Outcome {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<Outcome>;

  return (
    (result.state === 'unknown' && result.amendmentId === null) ||
    ((result.state === 'pending' || result.state === 'applied') &&
      typeof result.amendmentId === 'string' &&
      result.amendmentId.length > 0)
  );
}

function isStalePreviewError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error))
    return false;
  const response = error.response;

  if (
    typeof response !== 'object' ||
    response === null ||
    !('status' in response) ||
    !('data' in response)
  ) {
    return false;
  }

  const data = response.data;
  return (
    response.status === 409 &&
    typeof data === 'object' &&
    data !== null &&
    'code' in data &&
    data.code === 'ORDER_EDIT_PREVIEW_STALE'
  );
}

/** 실제 주문 줄의 수량 취소 한 건만 편집 관문으로 보낸다. */
export function CancelPreview({
  orderId,
  lines,
  targetLineId,
}: {
  orderId: string;
  lines: Line[];
  targetLineId?: string;
}) {
  const queryClient = useQueryClient();
  const selectableLines = lines.filter((line): line is Line & { id: string } =>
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
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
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
    setError('');

    try {
      const response = await client.post<unknown>(
        `${ALMONDYOUNG_API_BASE_URL}/order-edits/preview`,
        {
          salesOrderId: orderId,
          edit: {
            kind: 'cancel',
            cancelReason: reason,
            lines: [
              {
                salesOrderLineId: selectedLine.id,
                quantity: requestedQuantity,
              },
            ],
          },
        },
        { timeout: 10_000 }
      );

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
      const response = await client.post<unknown>(
        `${ALMONDYOUNG_API_BASE_URL}/order-edits/outcome`,
        { salesOrderId: command.orderId, kind: 'cancel' },
        { headers: { 'Idempotency-Key': command.key }, timeout: 10_000 }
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
      const response = await client.post<unknown>(
        `${ALMONDYOUNG_API_BASE_URL}/order-edits`,
        command.body,
        { headers: { 'Idempotency-Key': command.key }, timeout: 10_000 }
      );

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
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    } catch (error) {
      if (isStalePreviewError(error)) {
        try {
          window.sessionStorage.removeItem(pendingCancelStorageKey(orderId));
        } catch {
          // 다음 방문에서 같은 키로 결과를 다시 조회해도 안전하다.
        }
        setPending(null);
        setError(
          '미리보기 뒤 주문 상태가 바뀌었습니다. 주문을 다시 읽고 미리보기부터 진행해 주세요.'
        );
        void queryClient.invalidateQueries({ queryKey: ['cs'] });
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

  async function retryUnknown(): Promise<void> {
    if (
      commandInFlight.current ||
      outcome?.state !== 'unknown' ||
      pending?.version !== 2
    )
      return;

    await sendApply(pending);
  }

  return (
    <section
      id="cs-cancel-line"
      tabIndex={-1}
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label="상품 취소 미리보기"
    >
      <h3 className="text-sm font-semibold text-gray-900">
        상품 취소 영향 확인
      </h3>
      <p className="mt-1 text-sm text-gray-600">
        선택 상품의 취소 가능성과 영향을 확인한 뒤 한 건씩 적용합니다. 환불과
        정산 결과는 별도로 확인해야 합니다.
      </p>
      <p className="mt-1 text-xs text-gray-500">
        이 작업은 상품 수량 취소입니다. 발송취소, 송장번호 매칭 취소, 보류해제와
        구분해 진행하세요.
      </p>
      <p className="mt-1 text-xs text-amber-900">
        다른 탭·기기에서 같은 주문을 조작하면 중복 요청이 생길 수 있습니다. 적용
        전 주문 기록을 확인하세요.
      </p>

      {pending && (
        <div
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
          role="status"
        >
          <p className="font-medium">앞선 취소의 결과를 확인해야 합니다.</p>
          <p className="mt-1">
            결과를 모르는 동안 새 취소를 보내지 않습니다. 이 탭을 새로 고쳐도
            같은 작업 키로 결과를 다시 조회할 수 있습니다.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-2"
            disabled={working}
            onClick={() => void checkOutcome(pending)}
          >
            {working ? '결과 확인 중…' : '같은 작업 결과 확인'}
          </Button>
          {outcome?.state === 'unknown' && (
            <>
              <p className="mt-2">
                결과 모름: 미실행의 증거가 아닙니다. 계속 확인할 수 없으면 운영
                담당자가 주문 기록을 대조해야 합니다.
              </p>
              {pending.version === 2 && (
                <Button
                  type="button"
                  variant="outline"
                  className="mt-2"
                  disabled={working}
                  onClick={() => void retryUnknown()}
                >
                  같은 작업 다시 보내기
                </Button>
              )}
            </>
          )}
          {outcome?.state === 'pending' && (
            <p className="mt-2">
              작업 처리 중입니다. 취소·정산·환불 상태를 각각 확인해 주세요.
            </p>
          )}
        </div>
      )}

      {appliedStatus && (
        <p
          role="status"
          className="mt-3 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900"
        >
          주문 취소 편집이 기록됐습니다({appliedStatus}). 실제 환불·정산 완료는
          주문 상태에서 따로 확인하세요.
        </p>
      )}

      {outcome?.state === 'applied' && !pending && (
        <p
          role="status"
          className="mt-3 rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900"
        >
          같은 작업 키의 주문 취소 편집 기록을 확인했습니다. 환불·정산 완료는
          별도로 확인하세요.
        </p>
      )}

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
            disabled={!!pending || working || recoveryBlocked}
            onChange={(event) => {
              invalidate();
              setLineId(event.target.value);
              setQuantity('1');
            }}
          >
            <option value="">상품 선택</option>
            {selectableLines.map((line) => (
              <option key={line.id} value={line.id}>
                {line.productName ?? '상품'} · 최대 {line.quantity}개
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
          취소 미리보기에 사용할 상품 정보가 없습니다.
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
      {preview && (
        <div
          role="status"
          className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm"
        >
          <p className="font-medium">
            {preview.allowed
              ? 'Core 미리보기: 현재 조건에서 가능'
              : 'Core 미리보기: 거절'}
          </p>
          {preview.refusal && <p className="mt-1">{preview.refusal.message}</p>}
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
    </section>
  );
}
