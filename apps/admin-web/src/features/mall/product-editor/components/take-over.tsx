'use client';

import { useState } from 'react';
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
import { Spinner } from '@/components/ui/spinner';
import { parseServerError } from '@/lib/api/server-error';
import { useTakeOverDraftVersion } from '@/lib/services/products/mutations';

export const TAKE_OVER_LABEL = '이어서 작성하기';

type Props = {
  masterId: string;
  versionId: string;
  readOwnerId: () => Promise<string | null>;
  losesEdits?: boolean;
  onTaken: () => void;
};

export function TakeOver({
  masterId,
  versionId,
  readOwnerId,
  losesEdits = false,
  onTaken,
}: Props) {
  const { mutateAsync: takeOver } = useTakeOverDraftVersion();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);

    try {
      const expectedOwnerId = await readOwnerId();

      await takeOver({ masterId, versionId, expectedOwnerId });
      toast.success('이제 이어서 작성할 수 있어요.');
      setOpen(false);
      onTaken();
    } catch (takeOverError) {
      setError(
        parseServerError(takeOverError, '이어받지 못했어요. 다시 눌러 주세요.')
          .message
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Can run={useTakeOverDraftVersion}>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-2"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {TAKE_OVER_LABEL}
      </Button>

      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) {
            setOpen(next);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              다른 직원이 작성하던 상품입니다. 이어서 작성할까요?
            </AlertDialogTitle>
            <AlertDialogDescription>
              이어서 작성하면 그 직원은 볼 수만 있어요.
              {losesEdits &&
                ' 이 화면에서 저장하지 못한 내용은 사라지고, 저장된 내용을 다시 불러와요.'}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>닫기</AlertDialogCancel>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy && <Spinner size="sm" />}
              {TAKE_OVER_LABEL}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Can>
  );
}
