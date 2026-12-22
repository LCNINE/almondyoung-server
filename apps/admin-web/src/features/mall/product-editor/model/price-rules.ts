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

function lastOverride(rules: Rule[], variantId: string): number | null {
  let value: number | null = null;

  for (const rule of [...rules].sort((a, b) => a.order - b.order)) {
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

  return {
    editable: true,
    prices: new Map(
      variantIds.map((variantId) => [
        variantId,
        {
          price: lastOverride(basePriceRules, variantId),
          membershipPrice: lastOverride(membershipPriceRules, variantId),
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
    if (variantId === null || value === null) {
      continue;
    }

    groups.set(value, [...(groups.get(value) ?? []), variantId]);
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
