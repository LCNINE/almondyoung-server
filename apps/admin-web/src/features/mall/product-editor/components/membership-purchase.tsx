'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { BlockedReason } from '@/components/auth/blocked-reason';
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
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useUpdateRequiresMembership } from '@/lib/services/products/mutations';
import type { MasterVersionDetailDto } from '@/lib/services/products/products-detail.types';
import type { SaveWith } from '../../use-report-work';

type Props = {
  live: MasterVersionDetailDto;
  hasDraft: boolean;
  sendWrite: SaveWith;
};

export function MembershipPurchase({ live, hasDraft, sendWrite }: Props) {
  const id = useId();
  const { blockedReason } = usePermissionCheck();
  const reason = blockedReason(useUpdateRequiresMembership);
  const update = useUpdateRequiresMembership(live.masterId, live.id);
  const [isOn, setIsOn] = useState(
    live.purchaseConstraint?.requiresMembership ?? false
  );
  const [asking, setAsking] = useState(false);

  async function apply() {
    const next = !isOn;

    try {
      await sendWrite(() => update.mutateAsync(next));
      setIsOn(next);
      toast.success(
        next ? '이제 멤버십 회원만 살 수 있어요.' : '이제 누구나 살 수 있어요.'
      );
    } catch {
      toast.error('멤버십 전용 구매를 바꾸지 못했어요.');
    }
  }

  return (
    <div className="flex max-w-md items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>멤버십 전용 구매</Label>
        <p className="text-sm text-gray-600">
          멤버십 회원만 살 수 있어요. 다른 손님에게는 품절로 보여요.
        </p>
        <p className="text-sm text-gray-600">
          바꾸면 쇼핑몰에 바로 적용돼요.
          {hasDraft &&
            ' 쓰던 드래프트는 안 바뀌니, 반영할 때 바뀐 내용을 확인해 주세요.'}
        </p>
      </div>
      <BlockedReason reason={reason}>
        {(blocked) => (
          <Switch
            {...blocked}
            id={id}
            checked={isOn}
            disabled={update.isPending}
            onCheckedChange={reason ? undefined : () => setAsking(true)}
          />
        )}
      </BlockedReason>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isOn
                ? '누구나 살 수 있게 할까요?'
                : '멤버십 회원만 살 수 있게 할까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isOn
                ? '쇼핑몰에 바로 적용돼요.'
                : '쇼핑몰에 바로 적용돼요. 다른 손님에게는 품절로 보여요.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => void apply()}>
              {isOn ? '바로 끄기' : '바로 켜기'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
