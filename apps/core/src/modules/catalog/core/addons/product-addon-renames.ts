import { comboKey, type VariantOptionCombo } from '../products/services/channel-listing-reconciliation';

export function planAddonVariantRenames(
  previous: VariantOptionCombo[],
  next: VariantOptionCombo[],
): Map<string, string> {
  const renames = new Map<string, string>();
  const previousByKey = uniqueByComboKey(previous);
  const nextByKey = uniqueByComboKey(next);
  const nextIds = new Set(next.map((v) => v.variantId));

  for (const [key, oldId] of previousByKey) {
    const newId = nextByKey.get(key);
    if (!oldId || !newId || nextIds.has(oldId)) continue;

    renames.set(oldId, newId);
  }

  return renames;
}

function uniqueByComboKey(variants: VariantOptionCombo[]): Map<string, string | null> {
  const byKey = new Map<string, string | null>();

  for (const variant of variants) {
    const key = comboKey(variant.optionValueIds);
    byKey.set(key, byKey.has(key) ? null : variant.variantId);
  }

  return byKey;
}
