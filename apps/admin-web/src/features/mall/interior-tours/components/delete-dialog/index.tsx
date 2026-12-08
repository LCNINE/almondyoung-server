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
import type { InteriorTourDto } from '@/lib/types/dto/products';

type Props = {
  target: InteriorTourDto | null;
  isLoading: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

export function TourDeleteDialog({ target, isLoading, onConfirm, onClose }: Props) {
  return (
    <AlertDialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{target?.name} 을(를) 삭제할까요?</AlertDialogTitle>
          <AlertDialogDescription>
            스토어프론트 인테리어 목록에서 바로 빠집니다.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isLoading}>취소</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={isLoading}>
            삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
