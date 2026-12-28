import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadError } from '../../../status/components/load-error';
import {
  holdersText,
  limitText,
  type LineLimit,
} from '../../lib/receipt-line-cancel';

/** 취소와 회송이 함께 쓰는 한도 상태. limit 이 null 이면 아직 못 읽었다 */
export type LimitProps = {
  limit: LineLimit | null;
  limitError?: unknown;
  onRetryLimit?: () => void;
};

export function quantityOf(text: string, limit: LineLimit | null) {
  const quantity = Number(text);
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
  disabled,
  onChange,
}: LimitProps & {
  work: '취소' | '회송';
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();

  if (limitError) {
    return (
      <LoadError
        title={`${work}할 수 있는 수량을 불러오지 못했어요`}
        error={limitError}
        onRetry={() => onRetryLimit?.()}
      />
    );
  }

  if (!limit) return <p>불러오는 중이에요</p>;

  return (
    <>
      <p id={`${id}-limit`}>{limitText(limit, work)}</p>
      {limit.heldBy.length > 0 && (
        <p>
          {`작업 중인 주문 ${holdersText(limit.heldBy)}이 잡고 있는 수량은 뺐어요. 그 주문의 송장을 취소하면 더 ${work}할 수 있어요.`}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{work}할 수량</Label>
        <Input
          id={id}
          type="number"
          min={1}
          max={limit.max}
          aria-describedby={`${id}-limit`}
          value={value}
          disabled={disabled || limit.max === 0}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </>
  );
}
