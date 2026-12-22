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

export function LeaveDialog({ guard }: { guard: LeaveGuard }) {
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
          <AlertDialogTitle>아직 저장하지 못한 내용이 있어요</AlertDialogTitle>
          <AlertDialogDescription>
            지금 나가면 방금 쓴 내용이 사라질 수 있어요.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>계속 쓰기</AlertDialogCancel>
          <AlertDialogAction onClick={guard.leave}>나가기</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
