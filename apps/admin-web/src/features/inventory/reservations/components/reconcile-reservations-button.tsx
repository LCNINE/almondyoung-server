'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useReconcileReservations } from '@/lib/services/inventory';

export function ReconcileReservationsButton() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const submitted = useRef(false);
  const reconcile = useReconcileReservations();

  const handleOpenChange = (nextOpen: boolean) => {
    if (inFlight.current) return;

    setOpen(nextOpen);
    if (nextOpen) {
      submitted.current = false;
      setError(false);
    }
  };

  const handleConfirm = async () => {
    if (inFlight.current || submitted.current) return;

    inFlight.current = true;
    submitted.current = true;
    setPending(true);
    setError(false);

    try {
      const result = await reconcile.mutateAsync();
      setOpen(false);
      toast.success(
        `정리 결과: 완료된 출고주문 ${result.healedFos}건에서 예약 ${result.healedReservations}건을 해제했습니다.`
      );
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <Can run={useReconcileReservations}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => handleOpenChange(true)}
        disabled={pending}
      >
        {pending ? '처리 중...' : '예약 정합성 정리'}
      </Button>

      <AlertDialog open={open} onOpenChange={handleOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>남은 예약을 정리할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              전체 창고에서 출고·완료·취소된 출고주문에 남은 확정 예약만 찾아
              해제합니다. 실물 재고 원장은 바꾸지 않습니다. 결과에는 실제 해제된
              주문과 예약 건수가 표시됩니다.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              정리 결과를 확인하지 못했습니다. 예약 목록을 다시 확인한 뒤
              필요하면 다시 시도해 주세요.
            </p>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>취소</AlertDialogCancel>
            <Button
              onClick={() => void handleConfirm()}
              disabled={pending || error}
            >
              {pending
                ? '정리 중...'
                : error
                  ? '결과 확인 필요'
                  : '예약 정리 실행'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Can>
  );
}
