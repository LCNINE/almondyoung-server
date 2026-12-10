'use client';

import { useRouter } from 'next/navigation';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Can } from '@/components/auth/can';
import { parseServerError } from '@/lib/api/server-error';
import { useCopyMaster } from '@/lib/services/products/mutations';

type Props = {
  masterId: string | null;
  versionId?: string | null;
  disabled?: boolean;
  title?: string;
};

export function CopyProductAction({
  masterId,
  versionId,
  disabled,
  title,
}: Props) {
  const router = useRouter();
  const copyMaster = useCopyMaster();

  const handleClick = () => {
    if (!masterId || copyMaster.isPending) return;

    copyMaster.mutate(
      { masterId, versionId: versionId ?? undefined },
      {
        onSuccess: (created) => {
          toast.success('복사한 새 상품을 만들었어요. 확인하고 게시해 주세요.');
          router.push(
            `/mall/products-list/${created.masterId}?versionId=${created.id}`
          );
        },
        onError: (error) => {
          toast.error(
            parseServerError(error, '상품을 복사하지 못했어요.').message
          );
        },
      }
    );
  };

  return (
    <Can run={useCopyMaster}>
      <span title={title} className="inline-flex">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !masterId || copyMaster.isPending}
          onClick={handleClick}
        >
          {copyMaster.isPending ? (
            <Spinner size="sm" />
          ) : (
            <Copy className="w-3 h-3 mr-1" />
          )}
          복사해서 등록
        </Button>
      </span>
    </Can>
  );
}
