'use client';

import { useState } from 'react';
import { toast } from 'sonner';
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
import { Switch } from '@/components/ui/switch';
import { BlockedReason } from '@/components/auth/blocked-reason';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import { useUpdateWarehouse } from '@/lib/services/inventory';
import type { WarehouseDto } from '@/lib/types/dto/inventory';

export function ReturnsToggle({ warehouse }: { warehouse: WarehouseDto }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const mutation = useUpdateWarehouse();
  const { blockedReason } = usePermissionCheck();
  const reason = blockedReason(useUpdateWarehouse);
  const eligibleType =
    warehouse.type === 'domestic' || warehouse.type === 'return';

  const apply = async (acceptsReturns: boolean) => {
    try {
      await mutation.mutateAsync({
        id: warehouse.id,
        data: { acceptsReturns },
      });
      toast.success(
        acceptsReturns
          ? '반품 수취 창고로 설정했습니다.'
          : '새 반품의 목적지에서 제외했습니다.'
      );
    } catch (error) {
      toast.error(
        parseServerError(error, '반품 수취 설정을 바꾸지 못했습니다.').message
      );
    }
  };

  return (
    <>
      <div className="flex items-center gap-2">
        <BlockedReason reason={reason}>
          {(blocked) => (
            <Switch
              {...blocked}
              checked={warehouse.acceptsReturns}
              onCheckedChange={
                reason
                  ? undefined
                  : (next) => (next ? void apply(true) : setConfirmOpen(true))
              }
              disabled={mutation.isPending || !eligibleType}
              aria-label={`${warehouse.name} 반품 수취 여부`}
            />
          )}
        </BlockedReason>
        {!eligibleType && (
          <span className="text-muted-foreground text-xs">
            국내·반품 창고만 가능
          </span>
        )}
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>새 반품의 목적지에서 제외합니다</AlertDialogTitle>
            <AlertDialogDescription>
              이미 이 창고로 지정된 반품은 그대로 받습니다. 앞으로 접수하는
              반품의 목적지 목록에서만 빠집니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => void apply(false)}>
              제외하기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
