import { useEffect, useId, useRef, type ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadError } from '../../../status/components/load-error';
import {
  holdersText,
  limitText,
  RESEND_NOTICE,
  type LineLimit,
} from '../../lib/receipt-line-cancel';

/** 취소와 회송이 함께 쓰는 한도 상태. limit 이 null 이면 아직 못 읽었다 */
export type LimitProps = {
  limit: LineLimit | null;
  limitError?: unknown;
  onRetryLimit?: () => void;
};

/** 결과를 모르는 채 끝난 요청. 같은 내용으로 다시 보내면 같은 멱등 키가 나간다 */
export type UnsureRequest = {
  lineId: string;
  quantity: number;
  reason?: string;
};

export function quantityOf(
  text: string,
  limit: LineLimit | null,
  unsure: UnsureRequest | null
) {
  const quantity = Number(text);

  if (unsure && quantity === unsure.quantity) return quantity;

  const valid =
    !!limit &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= limit.max;

  return valid ? quantity : null;
}

export function QuantityField({
  work,
  value,
  limit,
  limitError,
  onRetryLimit,
  unsure,
  disabled,
  onChange,
}: LimitProps & {
  work: '취소' | '회송';
  value: string;
  unsure: UnsureRequest | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();

  if (limitError && !unsure) {
    return (
      <LoadError
        title={`${work}할 수 있는 수량을 불러오지 못했어요`}
        error={limitError}
        onRetry={() => onRetryLimit?.()}
      />
    );
  }

  if (!limit && !unsure) return <p>불러오는 중이에요</p>;

  return (
    <>
      {unsure && (
        <p role="alert" className="text-[#b42318]">
          {RESEND_NOTICE}
        </p>
      )}
      {!unsure && limit && <p id={`${id}-limit`}>{limitText(limit, work)}</p>}
      {!unsure && limit && limit.heldBy.length > 0 && (
        <p>
          {`작업 중인 주문 ${holdersText(limit.heldBy)}이 잡고 있는 수량은 뺐어요. 그 주문의 송장을 취소하면 더 ${work}할 수 있어요.`}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{work}할 수량</Label>
        <FocusedInput
          id={id}
          type="number"
          min={1}
          max={limit?.max}
          aria-describedby={`${id}-limit`}
          value={value}
          disabled={disabled || (!unsure && limit?.max === 0)}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </>
  );
}

function FocusedInput(props: ComponentProps<typeof Input>) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  return <Input ref={ref} {...props} />;
}
