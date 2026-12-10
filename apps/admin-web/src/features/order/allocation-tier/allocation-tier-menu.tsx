'use client';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { AllocationTier } from '@/lib/types/dto/fulfillment';
import { TIER_LABEL } from './allocation-tier-copy';

const TIERS: AllocationTier[] = ['priority', 'normal', 'low', 'hold'];

/** 순위 넷을 고르는 메뉴. 지금 순위에 표시가 붙는다(섞였거나 모르면 표시 없음). 고르면 onPick */
export function AllocationTierMenu({
  current,
  onPick,
  disabled = false,
  label = '순위 바꾸기',
  className,
}: {
  current: AllocationTier | 'mixed' | null;
  onPick: (tier: AllocationTier) => void;
  disabled?: boolean;
  className?: string;
  /** 트리거의 접근 가능한 이름 — 주문 번호를 아는 자리는 «주문 A-1 순위 바꾸기» */
  label?: string;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled} aria-label={label} className={className}>
          순위 바꾸기
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={current === 'mixed' || current === null ? '' : current}
        >
          {TIERS.map((tier) => (
            <DropdownMenuRadioItem
              key={tier}
              value={tier}
              onSelect={() => onPick(tier)}
            >
              {TIER_LABEL[tier]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
