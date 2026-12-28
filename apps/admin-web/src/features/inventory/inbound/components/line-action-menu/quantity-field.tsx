import {
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type RefObject,
} from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isCustomError } from '@/lib/api/customError';
import { LoadError } from '../../../status/components/load-error';
import { isUnknown } from '../../../status/utils/delete-reason';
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

/** 멱등 훅이 키를 지키는 실패. 같은 내용으로 다시 보내도 두 번 처리되지 않는다 */
export const canResend = (err: unknown) =>
  !isCustomError(err) || err.statusCode >= 500;

export function failureText(err: unknown, fallback: string) {
  if (canResend(err)) return '응답을 받지 못했어요';

  if (isUnknown(err)) {
    return '응답을 받지 못해 처리됐는지 알 수 없어요. 남은 수량을 확인해 주세요';
  }

  return err instanceof Error ? err.message : fallback;
}

export function quantityOf(
  text: string,
  limit: LineLimit | null,
  unsure: boolean
) {
  const quantity = Number(text);

  if (unsure) return quantity;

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
  focused,
  disabled,
  onChange,
}: LimitProps & {
  work: '취소' | '회송';
  value: string;
  /** 결과를 모르는 동안에는 보낸 그대로만 다시 보낸다 */
  unsure: boolean;
  /** 초점은 창을 연 뒤 처음 적을 수 있게 된 때 한 번만 준다 */
  focused: RefObject<boolean>;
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
          focused={focused}
          type="number"
          min={1}
          max={limit?.max}
          aria-describedby={`${id}-limit`}
          value={value}
          disabled={disabled || unsure || limit?.max === 0}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </>
  );
}

function FocusedInput({
  focused,
  disabled,
  ...props
}: ComponentProps<typeof Input> & { focused: RefObject<boolean> }) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (disabled || focused.current) return;

    focused.current = true;
    ref.current?.focus();
    ref.current?.select();
  }, [disabled, focused]);

  return <Input ref={ref} disabled={disabled} {...props} />;
}
