import { LIST_BUTTON } from '@/components/common/list-styles';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { cn } from '@/lib/utils/ui';

export function LoadError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mb-1.5 flex flex-wrap items-center gap-2 border border-[#ebccd1] bg-[#f2dede] px-3 py-2 text-[13px] text-[#a94442]"
    >
      <b>{title}</b>
      <span>{getServerDenyMessage(error, '잠시 뒤 다시 시도해 주세요')}</span>
      <button
        type="button"
        className={cn(LIST_BUTTON, 'text-[#222]')}
        onClick={onRetry}
      >
        다시 시도
      </button>
    </div>
  );
}
