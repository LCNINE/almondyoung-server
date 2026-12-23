import type { StockPolicyDto } from '../dto/resolve-matching.dto';

type SalePolicyInput = Pick<
  StockPolicyDto,
  'availabilityOverride' | 'comingSoonDate' | 'restockDate' | 'restockApproximate' | 'discontinuing'
>;

function comingSoonDatePatch(policy: SalePolicyInput | undefined, storedOverride: string | null | undefined) {
  const override = policy?.availabilityOverride;
  const nextOverride = override === undefined ? storedOverride : override;

  if (nextOverride !== 'coming_soon') {
    return override === undefined ? {} : { comingSoonDate: null };
  }

  if (policy?.comingSoonDate !== undefined) {
    return { comingSoonDate: policy.comingSoonDate };
  }

  return storedOverride === 'coming_soon' ? {} : { comingSoonDate: null };
}

export function hasSalePolicyInput(policy: SalePolicyInput | undefined): boolean {
  return [
    policy?.availabilityOverride,
    policy?.comingSoonDate,
    policy?.restockDate,
    policy?.restockApproximate,
    policy?.discontinuing,
  ].some((value) => value !== undefined);
}

export function toSalePolicyPatch(policy: SalePolicyInput | undefined, storedOverride: string | null | undefined) {
  return {
    ...(policy?.availabilityOverride !== undefined ? { availabilityOverride: policy.availabilityOverride } : {}),
    ...comingSoonDatePatch(policy, storedOverride),
    ...(policy?.restockDate !== undefined ? { restockDate: policy.restockDate } : {}),
    ...(policy?.restockApproximate !== undefined ? { restockApproximate: policy.restockApproximate } : {}),
    ...(policy?.discontinuing !== undefined ? { discontinuing: policy.discontinuing } : {}),
  };
}
