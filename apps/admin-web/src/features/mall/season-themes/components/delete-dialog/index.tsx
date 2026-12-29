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
import type { SeasonThemeDto } from '@/lib/types/dto/products';
import { THEME_NAME } from '../../form';

type Props = {
  open: boolean;
  target: SeasonThemeDto | null;
  isLoading: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
};

export function SeasonThemeDeleteDialog({
  open,
  target,
  isLoading,
  onConfirm,
  onOpenChange,
}: Props) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>시즌 테마 삭제</AlertDialogTitle>
          <AlertDialogDescription>
            <strong>{target && THEME_NAME[target.kind]}</strong> 테마를
            삭제합니다. 노출 중이면 쇼핑몰 헤더가 기본 모습으로 돌아갑니다.
            계속하시겠습니까?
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
