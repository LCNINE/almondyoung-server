'use client';

import { useId, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export function WithdrawalWaybillCheckbox({
  checked,
  onCheckedChange,
  trackingNo,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  trackingNo?: string | null;
}) {
  const id = useId();

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          aria-describedby={`${id}-help`}
        />
        <Label htmlFor={id}>송장도 같이 무효화</Label>
      </div>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        이 송장{trackingNo ? `(${trackingNo})` : ''}은 더 쓸 수 없게 돼요.
        상품을 담은 상자면 다 꺼낸 뒤에 무효화돼요.
      </p>
    </div>
  );
}

/** 어느 상자를 빼는지 보여 줄 때 쓴다. 없으면 상자 줄을 그리지 않는다 */
export interface ExcludeShipmentBox {
  orderLabel: string;
  itemSummary: string;
  totalQty?: number;
  stageLabel: string;
  /** 피킹이 시작돼 상품을 이미 꺼냈을 수 있는 상자 */
  started: boolean;
}

const WAYBILL_CHOICES = [
  {
    value: 'keep',
    label: '그대로 두기',
    help: '보통은 이쪽이에요. 이 송장번호를 계속 쓸 수 있어요',
  },
  {
    value: 'void',
    label: '버리기',
    help: '다른 주문과 묶거나 배송지가 바뀌었을 때만 골라요. 상품을 다 꺼낸 뒤 이 송장번호는 못 쓰게 돼요',
  },
] as const;

export function ExcludeShipmentDialog({
  trackingNo,
  box,
  defaultVoidWaybill,
  onClose,
  onConfirm,
}: {
  trackingNo?: string | null;
  box?: ExcludeShipmentBox;
  defaultVoidWaybill: boolean;
  onClose: () => void;
  onConfirm: (voidWaybill: boolean) => void;
}) {
  const id = useId();
  const [voidWaybill, setVoidWaybill] = useState(defaultVoidWaybill);

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent className="sm:max-w-[460px]">
        <AlertDialogHeader>
          <AlertDialogTitle>배치에서 빼기</AlertDialogTitle>
          <AlertDialogDescription className={cn(box && 'sr-only')}>
            이 상자를 배치에서 뺄까요?
          </AlertDialogDescription>
        </AlertDialogHeader>
        {box && (
          <div className="space-y-2.5">
            <div className="rounded-md border bg-gray-50 px-3 py-2.5 text-sm">
              <p className="font-semibold">
                {box.orderLabel} · {box.itemSummary}
              </p>
              <p className="mt-0.5 text-xs text-gray-500">
                {box.totalQty !== undefined && `${box.totalQty}개 · `}
                {box.stageLabel}
              </p>
            </div>
            {box.started && (
              <p className="break-keep text-sm text-gray-700">
                이미 꺼낸 상품이 있으면 물류앱에서 송장을 찍고 되돌림 바구니에
                넣어야 빼기가 끝나요.
              </p>
            )}
          </div>
        )}
        <div>
          <p className="mb-1.5 text-sm font-semibold">
            송장
            {trackingNo && (
              <span className="ml-1.5 font-mono text-xs font-normal text-gray-500">
                {trackingNo}
              </span>
            )}
          </p>
          <RadioGroup
            aria-label="송장"
            value={voidWaybill ? 'void' : 'keep'}
            onValueChange={(value) => setVoidWaybill(value === 'void')}
            className="gap-1.5"
          >
            {WAYBILL_CHOICES.map((choice) => (
              <div
                key={choice.value}
                onClick={() => setVoidWaybill(choice.value === 'void')}
                className={cn(
                  'flex cursor-pointer gap-2 rounded-md border px-3 py-2 text-sm',
                  (voidWaybill ? 'void' : 'keep') === choice.value &&
                    'border-gray-700'
                )}
              >
                <RadioGroupItem
                  id={`${id}-${choice.value}`}
                  value={choice.value}
                  aria-describedby={`${id}-${choice.value}-help`}
                  className="mt-0.5"
                />
                <div>
                  <Label htmlFor={`${id}-${choice.value}`} className="cursor-pointer">
                    {choice.label}
                  </Label>
                  <p
                    id={`${id}-${choice.value}-help`}
                    className="break-keep text-xs text-gray-500"
                  >
                    {choice.help}
                  </p>
                </div>
              </div>
            ))}
          </RadioGroup>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            className="bg-red-600 text-white hover:bg-red-700"
            onClick={() => onConfirm(voidWaybill)}
          >
            빼기
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
