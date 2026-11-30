import type { AllocationTier } from '@/lib/types/dto/fulfillment';
import { tierBadgeText } from './allocation-tier-copy';

const TONE: Record<AllocationTier | 'mixed', string> = {
  priority: 'bg-primary/10 text-primary',
  normal: '',
  low: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40',
  hold: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40',
  mixed: 'bg-muted text-foreground',
};

/** 주문의 배정 순위. 보통(정상)과 모르는 값은 그리지 않는다. 기본은 주문 번호 아래 한 줄 */
export function AllocationTierBadge({
  tier,
  className = 'mt-1 block',
}: {
  tier: AllocationTier | 'mixed' | null | undefined;
  className?: string;
}) {
  const text = tier ? tierBadgeText(tier) : null;
  if (!tier || !text) return null;
  return (
    <span
      className={`${className} w-fit rounded px-1.5 py-0.5 text-xs font-semibold ${TONE[tier]}`}
    >
      {text}
    </span>
  );
}
