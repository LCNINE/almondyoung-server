'use client';

import { useId, useState, type ReactNode } from 'react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { TOSS_BANKS } from '@/lib/constants/toss-banks';
import { useExecuteBankRefund } from '@/lib/services/wallet';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { RefundConfirmCell } from './confirm-cell';
import { canExecuteBankRefund } from './bank-refund';
import {
  useBankRefundForm,
  type BankRefundFormProps,
} from './use-bank-refund-form';

export function BankRefundForm({
  cancelled = false,
  ...props
}: BankRefundFormProps & { cancelled?: boolean }) {
  const id = useId();
  const { onClose } = props;
  const {
    bank,
    setBank,
    accountNumber,
    setAccountNumber,
    holderName,
    setHolderName,
    target,
    saved,
    busy,
    ready,
    uncertain,
    listFailed,
    submit,
  } = useBankRefundForm(props);

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {cancelled ? '주문을 취소했어요' : '계좌로 환불'}
        </DialogTitle>
        <DialogDescription>
          {target
            ? cancelled
              ? `무통장 결제라 ${target.amount.toLocaleString('ko-KR')}원을 돌려줄 계좌가 필요해요.`
              : `${target.amount.toLocaleString('ko-KR')}원을 입력한 계좌로 환불해요.`
            : '무통장 결제라 돌려줄 계좌가 필요해요. 환불 금액을 확인하고 있어요.'}
        </DialogDescription>
      </DialogHeader>
      {saved && (
        <p className="text-sm text-gray-500">
          고객이 남긴 환불 계좌를 미리 채웠어요. 가려진 정보는 다시 입력해
          주세요.
        </p>
      )}
      {target?.failureCode === 'PROVIDER_EXCEPTION' && (
        <p className="text-sm text-amber-700">
          이전 요청과 같은 계좌를 입력하세요. 송금 결과가 확인될 때까지 직접
          송금하지 마세요.
        </p>
      )}
      {listFailed && (
        <p role="alert">환불 내역을 불러오지 못했습니다. 다시 시도해 주세요.</p>
      )}
      <div className="space-y-2">
        <Label htmlFor={`${id}-bank`}>환불 은행</Label>
        <select
          id={`${id}-bank`}
          className="w-full border rounded p-2 text-sm"
          value={bank}
          onChange={(e) => setBank(e.target.value)}
          disabled={busy}
        >
          <option value="">은행 선택</option>
          {TOSS_BANKS.map((b) => (
            <option key={b.code} value={b.code}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-account`}>환불 계좌번호</Label>
        <Input
          id={`${id}-account`}
          value={accountNumber}
          inputMode="numeric"
          maxLength={20}
          disabled={busy}
          onChange={(e) => setAccountNumber(e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-holder`}>예금주명</Label>
        <Input
          id={`${id}-holder`}
          value={holderName}
          maxLength={100}
          disabled={busy}
          onChange={(e) => setHolderName(e.target.value)}
        />
      </div>
      <DialogFooter className="sm:justify-between">
        {!target && (
          <Button variant="link" className="text-gray-500 underline" disabled>
            직접 송금했어요
          </Button>
        )}
        {target?.manualConfirmable && !busy && !uncertain && (
          <RefundConfirmCell
            refund={target}
            label="직접 송금했어요"
            onConfirmed={onClose}
          />
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Can run={useExecuteBankRefund}>
            <Button
              className="bg-blue-600 text-white hover:bg-blue-700"
              onClick={submit}
              disabled={
                !ready || busy || (!!target && !canExecuteBankRefund(target))
              }
            >
              {busy ? '처리 중...' : '계좌로 환불'}
            </Button>
          </Can>
        </div>
      </DialogFooter>
    </>
  );
}

export function BankRefundButton({
  refund,
  primary = false,
  label = '계좌로 환불',
  className,
}: {
  refund: RefundDto;
  primary?: boolean;
  label?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  if (!canExecuteBankRefund(refund)) return null;

  return (
    <Can run={useExecuteBankRefund}>
      <Button
        size="sm"
        variant={primary ? 'default' : 'outline'}
        className={
          className ??
          (primary
            ? 'w-full bg-blue-600 text-white hover:bg-blue-700'
            : 'h-7 text-xs')
        }
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          {open && (
            <BankRefundForm
              refund={refund}
              intentId={refund.intentId}
              onClose={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </Can>
  );
}
