'use client';

import { type MenuItem } from '@/lib/utils/menu';
import { QuarantineMenuBadge } from './quarantine-menu-badge';
import { PrintOrderMenuBadge } from './print-order-menu-badge';
import { StepRemainingChip } from './order-step-remaining';

export function MenuItemBadges({ item }: { item: MenuItem }) {
  return (
    <>
      {item.hasQuarantineBadge && <QuarantineMenuBadge />}
      {item.hasPrintOrderBadge && <PrintOrderMenuBadge />}
      <StepRemainingChip item={item} />
    </>
  );
}
