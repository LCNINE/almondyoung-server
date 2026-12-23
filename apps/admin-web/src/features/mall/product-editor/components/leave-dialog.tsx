'use client';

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
import type { LeaveGuard } from '../lib/use-leave-guard';

type Props = {
  guard: LeaveGuard;
  title?: string;
  description?: string;
};

export function LeaveDialog({
  guard,
  title = '아직 저장하지 못한 내용이 있어요',
  description = '지금 나가면 방금 쓴 내용이 사라질 수 있어요.',
}: Props) {
  return (
    <AlertDialog
      open={guard.asking}
      onOpenChange={(open) => {
        if (!open) {
          guard.stay();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>계속 쓰기</AlertDialogCancel>
          <AlertDialogAction onClick={guard.leave}>나가기</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
