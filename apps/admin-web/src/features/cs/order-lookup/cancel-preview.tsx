'use client';

import { useRef, useState, type FormEvent } from 'react';
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';

type Line = { id?: string; productName?: string; quantity: number };
type CancelReason =
  | 'CUSTOMER_REQUEST'
  | 'OUT_OF_STOCK'
  | 'ADMIN_REQUEST'
  | 'OTHER';
type Effect = { text: string; tone: 'neutral' | 'gain' | 'loss' };
type Preview = {
  kind: 'cancel';
  allowed: boolean;
  refusal: { code: string; message: string } | null;
  effects: Effect[];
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

/** 적용은 결과 재조회 계약이 준비될 때까지 이 화면에서 열지 않는다. */
export function CancelPreview({
  orderId,
  lines,
  targetLineId,
}: {
  orderId: string;
  lines: Line[];
  targetLineId?: string;
}) {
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
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const requestVersion = useRef(0);
  const selectedLine = selectableLines.find((line) => line.id === lineId);
  const requestedQuantity = Number(quantity);
  const validQuantity =
    selectedLine &&
    Number.isSafeInteger(requestedQuantity) &&
    requestedQuantity >= 1 &&
    requestedQuantity <= selectedLine.quantity;

  function invalidate() {
    requestVersion.current += 1;
    setPreview(null);
    setError('');
    setLoading(false);
  }

  async function loadPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedLine || !validQuantity || loading) return;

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

  return (
    <section
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label="상품 취소 미리보기"
    >
      <h3 className="text-sm font-semibold text-gray-900">
        상품 취소 영향 확인
      </h3>
      <p className="mt-1 text-sm text-gray-600">
        선택 상품의 취소 가능성과 영향을 확인합니다. 이 화면에서는 취소를
        적용하지 않습니다.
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

        <button
          type="submit"
          className="rounded-md border border-primary px-4 py-2 text-sm text-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50"
          disabled={!validQuantity || loading}
        >
          {loading ? '확인 중…' : '영향 미리보기'}
        </button>
      </form>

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
            미리보기 뒤 주문 상태가 바뀔 수 있습니다. 적용 결과를
            확정·재조회하는 경로가 준비되기 전까지 이 화면의 취소 적용은
            보류합니다.
          </p>
          <button
            type="button"
            disabled
            className="mt-3 rounded-md border border-gray-300 px-4 py-2 text-gray-500"
          >
            취소 적용 준비 중
          </button>
        </div>
      )}
    </section>
  );
}
