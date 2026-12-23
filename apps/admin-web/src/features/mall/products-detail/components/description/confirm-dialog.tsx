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

export type Confirmation = {
  title: string;
  text: string;
  action: string;
  cancel?: string;
  answer: (confirmed: boolean) => void;
};

type Props = {
  confirmation: Confirmation | null;
  onAnswer: (confirmed: boolean) => void;
};

export function ConfirmDialog({ confirmation, onAnswer }: Props) {
  return (
    <AlertDialog
      open={confirmation !== null}
      onOpenChange={(next) => {
        if (!next) {
          onAnswer(false);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirmation?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {confirmation?.cancel ?? '취소'}
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => onAnswer(true)}>
            {confirmation?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
