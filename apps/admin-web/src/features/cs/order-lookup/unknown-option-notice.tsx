'use client';

import { Button } from '@/components/ui/button';
import { useCan } from '@/hooks/use-permission';
import { permissionLabel } from '@/lib/auth/permission-labels';

export function UnknownOptionNotice({
  failed,
  retrying,
  onRetry,
}: {
  failed: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const permission = useCan(['catalog.product.read']);
  const denied = permission.status === 'ready' && !permission.allowed;

  return (
    <div className="mb-3 text-sm text-amber-800">
      <p>
        옵션을 확인하지 못한 상품이 있습니다. 고객에게 안내하거나 취소하기 전에
        옵션을 확인하세요.
      </p>
      {denied ? (
        <p>
          필요한 권한: {permissionLabel('catalog.product.read')}. 권한 있는
          담당자에게 옵션을 확인해 달라고 전하세요.
        </p>
      ) : failed ? (
        <Button
          type="button"
          variant="outline"
          className="mt-1"
          disabled={retrying}
          onClick={onRetry}
        >
          옵션 다시 불러오기
        </Button>
      ) : (
        <p>
          상품 정보에서 이 품목을 찾지 못했습니다. 판매처의 주문에서 옵션을
          확인하세요.
        </p>
      )}
    </div>
  );
}
