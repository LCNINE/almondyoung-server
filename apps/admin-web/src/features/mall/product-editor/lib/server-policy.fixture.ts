import type { StockPolicyDto } from '@/lib/types/dto/matching';

function keep<T>(sent: T | undefined, stored: T): T {
  return sent === undefined ? stored : sent;
}

function writeComingSoonDate(
  before: StockPolicyDto,
  change: Partial<StockPolicyDto>
): string | null {
  const stored = before.comingSoonDate ?? null;
  const override = keep(
    change.availabilityOverride,
    before.availabilityOverride
  );

  if (override !== 'coming_soon') {
    return change.availabilityOverride === undefined ? stored : null;
  }

  if (change.comingSoonDate !== undefined) {
    return change.comingSoonDate;
  }

  return before.availabilityOverride === 'coming_soon' ? stored : null;
}

export function writeServerPolicy(
  before: StockPolicyDto,
  change: Partial<StockPolicyDto>,
  hasLinks = false
): StockPolicyDto {
  return {
    preStockSellable:
      change.preStockSellable ?? (hasLinks || before.preStockSellable),
    alwaysSellableZeroStock:
      change.alwaysSellableZeroStock ??
      (!hasLinks && before.alwaysSellableZeroStock),
    availabilityOverride: keep(
      change.availabilityOverride,
      before.availabilityOverride ?? null
    ),
    comingSoonDate: writeComingSoonDate(before, change),
    restockDate: keep(change.restockDate, before.restockDate ?? null),
    restockApproximate:
      change.restockApproximate ?? before.restockApproximate ?? false,
    discontinuing: change.discontinuing ?? before.discontinuing ?? false,
  };
}
