import type {
  PricingLayer,
  PricingRuleInput,
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import type { EditorRow } from './editor-row';

type TablePrice = { price: number | null; membershipPrice: number | null };

type TablePrices =
  | { editable: true; prices: Map<string, TablePrice> }
  | { editable: false };

type Rules = ReplacePricingRulesDto | PricingRulesResponseDto;

type Rule = Rules['basePriceRules'][number];

function isTableRule(rule: Rule): boolean {
  return rule.operationType === 'override' && rule.scopeType !== 'with_option';
}

function sortByOrder(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => a.order - b.order);
}

function lastOverride(rules: Rule[], variantId: string): number | null {
  let value: number | null = null;

  for (const rule of rules) {
    const matches =
      rule.scopeType === 'all_variants' ||
      rule.scopeTargetIds?.includes(variantId);

    if (matches) {
      value = rule.operationValue;
    }
  }

  return value;
}

export function readTablePrices(
  rules: Rules,
  variantIds: string[]
): TablePrices {
  const { basePriceRules, membershipPriceRules } = rules;

  if (![...basePriceRules, ...membershipPriceRules].every(isTableRule)) {
    return { editable: false };
  }

  const sortedBaseRules = sortByOrder(basePriceRules);
  const sortedMembershipRules = sortByOrder(membershipPriceRules);

  return {
    editable: true,
    prices: new Map(
      variantIds.map((variantId) => [
        variantId,
        {
          price: lastOverride(sortedBaseRules, variantId),
          membershipPrice: lastOverride(sortedMembershipRules, variantId),
        },
      ])
    ),
  };
}

function groupByPrice(
  layer: PricingLayer,
  entries: { variantId: string | null; value: number | null }[]
): PricingRuleInput[] {
  const groups = new Map<number, string[]>();

  for (const { variantId, value } of entries) {
    if (variantId === null || value === null || value <= 0) {
      continue;
    }

    const group = groups.get(value);

    if (group) {
      group.push(variantId);
    } else {
      groups.set(value, [variantId]);
    }
  }

  return [...groups].map(([operationValue, scopeTargetIds], index) => ({
    order: index + 1,
    layer,
    scopeType: 'variants',
    scopeTargetIds,
    operationType: 'override',
    operationValue,
  }));
}

export function toPricingRules(
  rows: Pick<EditorRow, 'variantId' | 'price' | 'membershipPrice'>[]
): ReplacePricingRulesDto {
  return {
    basePriceRules: groupByPrice(
      'base_price',
      rows.map((row) => ({ variantId: row.variantId, value: row.price }))
    ),
    membershipPriceRules: groupByPrice(
      'membership_price',
      rows.map((row) => ({
        variantId: row.variantId,
        value: row.membershipPrice,
      }))
    ),
  };
}

function applyRules(
  start: number,
  rules: Rule[],
  variantId: string,
  valueIds: string[]
): number {
  return sortByOrder(rules).reduce((price, rule) => {
    const targets = rule.scopeTargetIds ?? [];
    const matches =
      rule.scopeType === 'all_variants' ||
      (rule.scopeType === 'variants'
        ? targets.includes(variantId)
        : targets.some((id) => valueIds.includes(id)));

    if (!matches) {
      return price;
    }

    switch (rule.operationType) {
      case 'offset':
        return price + rule.operationValue;
      case 'scale':
        return Math.ceil((price * (1000 + rule.operationValue)) / 1000);
      case 'override':
        return rule.operationValue;
    }
  }, start);
}

export function calculatePrices(
  { basePriceRules, membershipPriceRules }: Rules,
  variantId: string,
  valueIds: string[]
): { price: number; membershipPrice: number } {
  const price = applyRules(0, basePriceRules, variantId, valueIds);
  const membershipPrice = applyRules(
    price,
    membershipPriceRules,
    variantId,
    valueIds
  );

  return {
    price: Math.max(0, price),
    membershipPrice: Math.max(0, membershipPrice),
  };
}
