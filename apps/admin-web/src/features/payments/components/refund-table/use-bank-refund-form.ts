'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { usePermissionCheck } from '@/hooks/use-permission';
import { TOSS_BANKS } from '@/lib/constants/toss-banks';
import { useExecuteBankRefund, walletQueryKeys } from '@/lib/services/wallet';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { isPendingBankRefund, listBankRefunds } from './bank-refund';

export type BankRefundFormProps = {
  intentId: string;
  refund?: RefundDto;
  excludedRefundIds?: string[];
  savedAccount?: RefundDto['refundReceiveAccount'];
  onClose: () => void;
};

/** 계좌 환불 입력과 송금. 모양이 다른 두 창이 같은 동작을 쓴다 */
export function useBankRefundForm({
  intentId,
  refund,
  excludedRefundIds = [],
  savedAccount,
  onClose,
}: BankRefundFormProps) {
  const [bank, setBank] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [holderName, setHolderName] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [looking, setLooking] = useState(false);
  const [resolvedRefund, setResolvedRefund] = useState<RefundDto>();
  const dirty = useRef(false);
  const active = useRef(true);
  const execute = useExecuteBankRefund();
  const { can } = usePermissionCheck();
  const query = { intentId, status: 'PENDING' };
  const refunds = useQuery({
    queryKey: [...walletQueryKeys.refundList(query), 'bank-account'],
    queryFn: () => listBankRefunds(query),
    enabled: !refund && can(['payment.refund.read']),
    retry: false,
    refetchInterval: (query) =>
      !refund && query.state.dataUpdateCount + query.state.errorUpdateCount < 5
        ? 1500
        : false,
  });
  const target =
    resolvedRefund ??
    refund ??
    refunds.data?.find(
      (item) =>
        isPendingBankRefund(item) && !excludedRefundIds.includes(item.id)
    );
  const saved = target?.refundReceiveAccount ?? savedAccount;
  const busy = looking || execute.isPending;
  const ready =
    TOSS_BANKS.some((b) => b.code === bank) &&
    /^\d{1,20}$/.test(accountNumber) &&
    !!holderName.trim() &&
    !holderName.includes('*');

  useEffect(() => {
    active.current = true;

    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (dirty.current) return;

    setBank(saved?.bank ?? '');
    setAccountNumber(
      saved && /^\d{1,20}$/.test(saved.accountNumber) ? saved.accountNumber : ''
    );
    setHolderName(
      saved && !saved.holderName.includes('*') ? saved.holderName : ''
    );
  }, [saved]);

  const submit = async () => {
    if (!ready || busy) return;

    setLooking(true);

    try {
      let current = target;

      for (let attempt = 0; !current && attempt < 5; attempt += 1) {
        if (attempt > 0)
          await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!active.current) return;

        const candidates = await listBankRefunds(query);

        current = candidates.find(
          (item) =>
            isPendingBankRefund(item) && !excludedRefundIds.includes(item.id)
        );
      }

      if (!active.current) return;
      if (!current) {
        toast.info(
          '환불을 준비하고 있어요. 잠시 뒤 주문내역에서 다시 눌러 주세요.'
        );
        onClose();

        return;
      }

      setResolvedRefund(current);
      const executing = current;

      execute.mutate(
        {
          refundId: current.id,
          intentId,
          account: { bank, accountNumber, holderName: holderName.trim() },
        },
        {
          onSuccess: (result) => {
            setResolvedRefund({
              ...executing,
              ...result,
              paymentMethodType: executing.paymentMethodType,
            });

            if (result.status === 'SUCCEEDED') {
              toast.success('계좌 환불이 완료되었습니다.');
              onClose();
            } else if (result.rejectedCode) {
              toast.error(
                result.status === 'PENDING'
                  ? `토스가 환불을 거절했어요(${result.rejectedCode}). 계좌 정보를 확인하고 다시 시도해 주세요.`
                  : `환불이 거절되었습니다: ${result.rejectedCode}`
              );
            } else if (result.status === 'PENDING') {
              toast.error(
                '자동 송금할 수 없는 결제입니다. 수동 송금 후 완료 처리해 주세요.'
              );
            } else {
              toast.error(
                result.failureCode === 'PROVIDER_EXCEPTION'
                  ? '송금 결과를 확인하지 못했습니다. 같은 계좌로 다시 확인해 주세요. 직접 송금하지 마세요.'
                  : `환불이 거절되었습니다: ${result.failureCode ?? 'UNKNOWN'}`
              );
            }
          },
          onError: () => {
            setUncertain(true);
            toast.error(
              '환불 결과를 확인하지 못했습니다. 새로고침 후 환불 상태를 확인해 주세요.'
            );
          },
        }
      );
    } catch {
      toast.error(
        '환불 내역을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.'
      );
    } finally {
      setLooking(false);
    }
  };

  const edit = (set: (value: string) => void) => (value: string) => {
    dirty.current = true;
    set(value);
  };

  return {
    bank,
    setBank: edit(setBank),
    accountNumber,
    setAccountNumber: edit((value) =>
      setAccountNumber(value.replace(/[\s-]/g, ''))
    ),
    holderName,
    setHolderName: edit(setHolderName),
    target,
    saved,
    busy,
    sending: execute.isPending,
    ready,
    uncertain,
    listFailed: refunds.isError,
    submit,
  };
}
