import { BadRequestError } from '@app/shared';
import { HeldStockChangeDto, HeldStockLinkDto } from '../dto/held-stock-change.dto';
import { MatchingPolicyDto } from '../dto/upsert-matching.dto';

export interface StoredStock {
  links: HeldStockLinkDto[];
  policy: MatchingPolicyDto;
}

const POLICY_KEYS = [
  'preStockSellable',
  'alwaysSellableZeroStock',
  'availabilityOverride',
  'comingSoonDate',
  'restockDate',
  'restockApproximate',
  'discontinuing',
] as const;

export function linksKey(links: HeldStockLinkDto[]): string {
  return links
    .map((link) => `${link.skuId.toLowerCase()}:${link.quantity}`)
    .sort()
    .join();
}

function normalise(policy: MatchingPolicyDto, storedOverride: string | null | undefined) {
  const override = policy.availabilityOverride === undefined ? storedOverride : policy.availabilityOverride;

  return {
    preStockSellable: policy.preStockSellable,
    alwaysSellableZeroStock: policy.alwaysSellableZeroStock,
    availabilityOverride: policy.availabilityOverride === undefined ? undefined : (policy.availabilityOverride ?? null),
    comingSoonDate:
      policy.comingSoonDate === undefined
        ? undefined
        : override === 'coming_soon'
          ? (policy.comingSoonDate ?? null)
          : null,
    restockDate: policy.restockDate === undefined ? undefined : (policy.restockDate ?? null),
    restockApproximate: policy.restockApproximate,
    discontinuing: policy.discontinuing,
  };
}

export function assertHeldStockChange(change: HeldStockChangeDto): void {
  const policyKeys = POLICY_KEYS.filter((key) => change.policy?.[key] !== undefined);

  if (change.links === undefined && policyKeys.length === 0) {
    throw new BadRequestError('바꿀 재고 연결이나 판매 방식이 없습니다');
  }

  if (change.links !== undefined && change.expected.links === undefined) {
    throw new BadRequestError('재고 연결을 바꾸려면 화면에서 본 연결을 함께 보내야 합니다');
  }

  if (policyKeys.some((key) => change.expected.policy?.[key] === undefined)) {
    throw new BadRequestError('판매 방식을 바꾸려면 화면에서 본 값을 함께 보내야 합니다');
  }

  if (hasStrayDate(change.policy, change.expected.policy) || hasStrayDate(change.expected.policy)) {
    throw new BadRequestError('출시일은 출시 예정일 때만 보낼 수 있습니다');
  }
}

function hasStrayDate(policy: MatchingPolicyDto | undefined, seen?: MatchingPolicyDto): boolean {
  const override =
    policy?.availabilityOverride === undefined ? seen?.availabilityOverride : policy.availabilityOverride;

  return Boolean(policy?.comingSoonDate) && override !== 'coming_soon';
}

export function hasHeldStockChanged(change: HeldStockChangeDto, stored: StoredStock): boolean {
  const { expected } = change;

  if (expected.links !== undefined && linksKey(expected.links) !== linksKey(stored.links)) {
    return true;
  }

  if (!expected.policy) {
    return false;
  }

  const seen = normalise(expected.policy, stored.policy.availabilityOverride);
  const now = normalise(
    {
      preStockSellable: stored.policy.preStockSellable ?? true,
      alwaysSellableZeroStock: stored.policy.alwaysSellableZeroStock ?? false,
      availabilityOverride: stored.policy.availabilityOverride ?? null,
      comingSoonDate: stored.policy.comingSoonDate ?? null,
      restockDate: stored.policy.restockDate ?? null,
      restockApproximate: stored.policy.restockApproximate ?? false,
      discontinuing: stored.policy.discontinuing ?? false,
    },
    stored.policy.availabilityOverride,
  );

  return POLICY_KEYS.some((key) => seen[key] !== undefined && seen[key] !== now[key]);
}

export function isHeldStockApplied(change: HeldStockChangeDto, stored: StoredStock): boolean {
  if (change.policy?.comingSoonDate && stored.policy.availabilityOverride !== 'coming_soon') {
    return false;
  }

  return !hasHeldStockChanged({ ...change, expected: { links: change.links, policy: change.policy } }, stored);
}
