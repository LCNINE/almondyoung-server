'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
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
  parsePendingRecipient,
  pendingRecipientStorageKey,
  serializePendingRecipient,
  type PendingRecipient,
} from './recipient-recovery';

type Address = {
  recipientName: string;
  phone: string;
  postalCode: string;
  roadAddress: string;
  detailAddress: string;
  deliveryNote?: string;
};
type Edit = {
  kind: 'recipient';
  recipientSnapshot?: Address;
  entrancePassword?: string;
};
type Preview = {
  kind: 'recipient';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  effects: Array<{ text: string; tone: 'neutral' | 'gain' | 'loss' }>;
  token: string | null;
};

const EMPTY_ADDRESS = {
  recipientName: '',
  phone: '',
  postalCode: '',
  roadAddress: '',
  detailAddress: '',
  deliveryNote: '',
};
const ADDRESS_FIELDS = [
  ['recipientName', '받는 분'],
  ['phone', '연락처'],
  ['postalCode', '우편번호'],
  ['roadAddress', '도로명 주소'],
  ['detailAddress', '상세 주소'],
  ['deliveryNote', '배송 메모'],
] as const;

function isPreview(value: unknown): value is Preview {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<Preview>;

  return (
    result.kind === 'recipient' &&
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
  const outcome = value as Partial<OrderActionOutcome>;

  return (
    (outcome.state === 'unknown' && outcome.amendmentId === null) ||
    ((outcome.state === 'pending' || outcome.state === 'applied') &&
      typeof outcome.amendmentId === 'string' &&
      outcome.amendmentId.length > 0)
  );
}

function isApplyResult(value: unknown): value is {
  kind: 'recipient';
  amendmentId: string;
  status: string;
} {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as {
    kind?: unknown;
    amendmentId?: unknown;
    status?: unknown;
  };

  return (
    result.kind === 'recipient' &&
    typeof result.amendmentId === 'string' &&
    typeof result.status === 'string'
  );
}

function refusalNextStep(code: string): string {
  switch (code) {
    case 'ORDER_EDIT_ORDER_CLOSED':
      return '닫힌 주문입니다. 반품·교환 진행 내역을 확인하세요.';
    case 'ORDER_EDIT_BOX_NOT_DRAFT':
    case 'ORDER_EDIT_BOX_IN_WORK':
    case 'ORDER_EDIT_BLOCKED':
      return '상자·출고 상태를 확인하고 출고 담당자에게 넘기세요.';
    case 'ORDER_EDIT_NOTHING_TO_CHANGE':
      return '바뀌는 정보가 없습니다. 입력을 다시 확인하세요.';
    case 'ORDER_EDIT_NOT_PERMITTED':
      return '수령인 정정 권한이 있는 주문 담당자에게 넘기세요.';
    default:
      return '주문 상태와 작업 기록을 확인한 뒤 주문 담당자에게 넘기세요.';
  }
}

/** The input value is masked; a server message must never reveal the raw password. */
function hidePassword(text: string, password: string): string {
  return password ? text.split(password).join('••••') : text;
}

export function RecipientPreview({
  orderId,
  closed,
}: {
  orderId: string;
  closed: boolean;
}) {
  const queryClient = useQueryClient();
  const [changeAddress, setChangeAddress] = useState(true);
  const [changePassword, setChangePassword] = useState(false);
  const [address, setAddress] = useState(EMPTY_ADDRESS);
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<PendingRecipient | null>(null);
  const [outcome, setOutcome] = useState<OrderActionOutcome | null>(null);
  const [appliedStatus, setAppliedStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const requestVersion = useRef(0);
  const commandInFlight = useRef(false);
  const passwordAtPreview = useRef('');
  const addressValid =
    !changeAddress ||
    (Object.entries(address).every(
      ([field, value]) => field === 'deliveryNote' || value.trim().length > 0
    ) &&
      Object.values(address).every((value) => value.length <= 200));
  const passwordValid =
    !changePassword || (password.trim().length > 0 && password.length <= 100);
  const inputValid =
    (changeAddress || changePassword) && addressValid && passwordValid;
  const locked = Boolean(pending) || working || recoveryBlocked;

  useReportOrderWorkStatus(
    orderId,
    'recipient',
    !appliedStatus &&
      (!changeAddress ||
        changePassword ||
        Object.values(address).some((value) => value.trim() !== '') ||
        password !== '' ||
        reason.trim() !== ''),
    Boolean(pending) || recoveryBlocked
  );

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(
        pendingRecipientStorageKey(orderId)
      );
      const recovered = parsePendingRecipient(stored, orderId);

      setPending(recovered);
      if (stored && !recovered) {
        setRecoveryBlocked(true);
        setError(
          '이전 작업 키를 확인할 수 없습니다. 주문 기록을 수동 대조해 주세요.'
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
    if (!recoveryBlocked) setError('');
  }

  function clearSensitiveInput() {
    setPassword('');
    setAddress(EMPTY_ADDRESS);
    passwordAtPreview.current = '';
  }

  function editOfInput(): Edit {
    return {
      kind: 'recipient',
      ...(changeAddress
        ? {
            recipientSnapshot: {
              recipientName: address.recipientName.trim(),
              phone: address.phone.trim(),
              postalCode: address.postalCode.trim(),
              roadAddress: address.roadAddress.trim(),
              detailAddress: address.detailAddress.trim(),
              ...(address.deliveryNote.trim()
                ? { deliveryNote: address.deliveryNote.trim() }
                : {}),
            },
          }
        : {}),
      ...(changePassword ? { entrancePassword: password } : {}),
    };
  }

  async function loadPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inputValid || closed || loading || locked || !recoveryReady) return;

    const version = ++requestVersion.current;
    setLoading(true);
    setPreview(null);
    setError('');

    try {
      const response = await orderActionClient.preview(orderId, editOfInput());

      if (version !== requestVersion.current) return;
      if (!isPreview(response.data))
        throw new Error('Invalid preview response');
      passwordAtPreview.current = password;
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

  async function checkOutcome(command: PendingRecipient) {
    if (commandInFlight.current) return;
    commandInFlight.current = true;
    setWorking(true);
    setError('');

    try {
      const response = await orderActionClient.outcome(
        'recipient',
        command.orderId,
        command.key
      );
      if (!isOutcome(response.data))
        throw new Error('Invalid outcome response');

      setOutcome(response.data);
      if (response.data.state === 'applied') {
        try {
          window.sessionStorage.removeItem(pendingRecipientStorageKey(orderId));
        } catch {
          // Keeping the key only repeats a read-only outcome query.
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
      !inputValid ||
      !preview?.allowed ||
      !preview.token ||
      !reason.trim()
    ) {
      return;
    }

    if (typeof window.crypto?.randomUUID !== 'function') {
      setError('안전한 작업 키를 만들 수 없어 적용을 시작할 수 없습니다.');
      return;
    }

    const command: PendingRecipient = {
      orderId,
      key: window.crypto.randomUUID(),
      kind: 'recipient',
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
        pendingRecipientStorageKey(orderId),
        serializePendingRecipient(command)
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
        window.sessionStorage.removeItem(pendingRecipientStorageKey(orderId));
      } catch {
        // Outcome lookup stays available on the next visit.
      }
      setPending(null);
      setAppliedStatus(response.data.status);
      clearSensitiveInput();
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
      const response: unknown =
        caught instanceof CustomError ? (caught.response as unknown) : null;
      const code =
        typeof response === 'object' &&
        response !== null &&
        'code' in response &&
        typeof response.code === 'string'
          ? response.code
          : null;
      const serverMessage =
        typeof response === 'object' &&
        response !== null &&
        'message' in response &&
        typeof response.message === 'string'
          ? response.message
          : '요청이 거절됐습니다.';
      const status = caught instanceof CustomError ? caught.statusCode : null;
      const stale = status === 409 && code === 'ORDER_EDIT_PREVIEW_STALE';
      const refused =
        status !== null &&
        status >= 400 &&
        status < 500 &&
        status !== 401 &&
        status !== 408 &&
        status !== 429 &&
        code !== 'ORDER_EDIT_IN_PROGRESS' &&
        code !== 'FULFILLMENT_COMMAND_IN_PROGRESS' &&
        code !== 'FULFILLMENT_IDEMPOTENCY_MISMATCH';

      if (stale || refused) {
        try {
          window.sessionStorage.removeItem(pendingRecipientStorageKey(orderId));
          setPending(null);
          setError(
            stale
              ? '미리보기 뒤 주문 상태가 바뀌었습니다. 다시 확인해 주세요.'
              : `${hidePassword(serverMessage, password)} 다음: ${refusalNextStep(code ?? '')}`
          );
        } catch {
          clearSensitiveInput();
          setError(
            '작업 키를 정리하지 못했습니다. 같은 키의 결과를 확인해 주세요.'
          );
        }
      } else {
        clearSensitiveInput();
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
      kind="recipient"
      orderId={orderId}
      actionLabel="받는 분·주소 변경"
      resultNotice="주문 원본 배송지는 바뀌지 않습니다. 상자와 출력물 상태를 다시 확인하세요."
      pending={Boolean(pending)}
      outcome={outcome}
      appliedStatus={appliedStatus}
      working={working}
      onCheckOutcome={() => {
        if (pending) void checkOutcome(pending);
      }}
    >
      <p className="mt-2 text-xs text-amber-900">
        이 주문의 수정 가능한 상자 전체에 적용됩니다. 묶어 보내는 다른 주문에도
        영향을 줄 수 있습니다. 기존 출력물은 옛 주소일 수 있으니 Core 영향
        미리보기를 확인하세요.
      </p>
      {pending && (
        <p className="mt-2 text-xs text-gray-600">
          개인정보 입력 원문은 복구용으로 보관하지 않습니다. 결과를 확인한 뒤 새
          정정이 필요하면 다시 입력해 주세요.
        </p>
      )}

      <form
        onSubmit={(event) => void loadPreview(event)}
        className="mt-3 space-y-3"
      >
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={changeAddress}
              disabled={locked}
              onChange={(event) => {
                invalidate();
                setChangeAddress(event.target.checked);
              }}
            />
            받는 분·주소 변경
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={changePassword}
              disabled={locked}
              onChange={(event) => {
                invalidate();
                setChangePassword(event.target.checked);
              }}
            />
            공동현관 비밀번호 변경
          </label>
        </div>

        {changeAddress && (
          <div className="grid gap-3 sm:grid-cols-2">
            {ADDRESS_FIELDS.map(([field, label]) => (
              <label
                key={field}
                className="flex min-w-0 flex-col gap-1 text-sm"
              >
                {label}
                <input
                  type="text"
                  name={field}
                  autoComplete="off"
                  maxLength={200}
                  required={field !== 'deliveryNote'}
                  className="w-full min-w-0 rounded-md border border-gray-300 p-2"
                  value={address[field]}
                  disabled={locked}
                  onChange={(event) => {
                    invalidate();
                    setAddress((current) => ({
                      ...current,
                      [field]: event.target.value,
                    }));
                  }}
                />
              </label>
            ))}
          </div>
        )}

        {changePassword && (
          <label className="flex flex-col gap-1 text-sm">
            공동현관 비밀번호
            <input
              type="password"
              name="entrancePassword"
              autoComplete="new-password"
              maxLength={100}
              required
              className="w-full rounded-md border border-gray-300 p-2"
              value={password}
              disabled={locked}
              onChange={(event) => {
                invalidate();
                setPassword(event.target.value);
              }}
            />
          </label>
        )}

        <Button
          type="submit"
          variant="outline"
          disabled={
            !inputValid || closed || locked || loading || !recoveryReady
          }
        >
          {loading ? '확인 중…' : '영향 미리보기'}
        </Button>
      </form>

      <label className="mt-3 flex flex-col gap-1 text-sm">
        작업 사유
        <input
          type="text"
          autoComplete="off"
          maxLength={480}
          value={reason}
          disabled={locked}
          className="w-full rounded-md border border-gray-300 p-2"
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <p className="mt-1 text-xs text-gray-500">
        사유에는 이름·연락처·주소·비밀번호를 입력하지 마세요.
      </p>

      {closed && (
        <p className="mt-2 text-sm text-gray-600">
          닫힌 주문은 새 정정을 시작할 수 없습니다. 이전 작업 결과 확인은 계속
          사용할 수 있습니다.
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
              ? 'Core 미리보기: 현재 조건에서 가능'
              : 'Core 미리보기: 거절'}
          </p>
          {preview.refusal && (
            <>
              <p className="mt-1">
                {hidePassword(
                  preview.refusal.message,
                  passwordAtPreview.current
                )}
              </p>
              <p className="mt-1 text-gray-600">
                다음: {refusalNextStep(preview.refusal.code)}
              </p>
            </>
          )}
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {preview.effects.map((effect, index) => (
              <li key={index}>
                {hidePassword(effect.text, passwordAtPreview.current)}
              </li>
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
            {working ? '적용 중…' : '수령인 정보 적용'}
          </Button>
        </div>
      )}
    </OrderActionPanel>
  );
}
