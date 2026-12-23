import { products } from '@/lib/api/domains';
import { matchingClient } from '@/lib/api/domains/matching/matching.client';
import { parseServerError } from '@/lib/api/server-error';
import type { StockPolicyDto } from '@/lib/types/dto/matching';
import { chooseVersion } from '../model/editor-screen';
import { readSaleDate, readSaleMode } from '../model/sale-mode';
import type { LoadedEditor, LoadedMatching, LoadedVersion } from './save-plan';

const MATCHING_READ_LIMIT = 500;

export async function nullWhenDenied<T>(
  request: Promise<T>
): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (parseServerError(error).denied) {
      return null;
    }

    throw error;
  }
}

export async function readMatchings(variantIds: string[]) {
  const chunks = Array.from(
    { length: Math.ceil(variantIds.length / MATCHING_READ_LIMIT) },
    (_, index) =>
      variantIds.slice(
        index * MATCHING_READ_LIMIT,
        (index + 1) * MATCHING_READ_LIMIT
      )
  );
  const responses = await Promise.all(
    chunks.map((ids) => matchingClient.getVariantMatchingBatch(ids))
  );

  return responses.flatMap((response) => response.data);
}

function isDefaultPolicy(policy: StockPolicyDto): boolean {
  return (
    readSaleMode(policy) === 'backorder' &&
    readSaleDate(policy) === null &&
    !policy.alwaysSellableZeroStock &&
    !policy.discontinuing
  );
}

function toCombination(
  variant: LoadedVersion['version']['variants'][number]
): string {
  return variant.optionValues
    .map((value) => value.id)
    .sort()
    .join('.');
}

function inheritPolicy(
  item: LoadedMatching,
  twin: LoadedMatching
): StockPolicyDto {
  if (item.hasPolicy === undefined || twin.hasPolicy === undefined) {
    return !item.matching && isDefaultPolicy(item.stockPolicy)
      ? twin.stockPolicy
      : item.stockPolicy;
  }

  const marks =
    item.hasPolicy || !twin.hasPolicy ? item.stockPolicy : twin.stockPolicy;
  const flags = !item.matching && twin.matching ? twin.stockPolicy : marks;
  const own = item.matching ? item.stockPolicy : flags;

  return {
    ...marks,
    preStockSellable: own.preStockSellable,
    alwaysSellableZeroStock: own.alwaysSellableZeroStock,
  };
}

export function inheritMatchings(
  draft: LoadedVersion,
  live: LoadedVersion
): LoadedVersion['matchings'] {
  const liveIdByCombination = new Map(
    live.version.variants.map((variant) => [toCombination(variant), variant.id])
  );
  const liveById = new Map(
    live.matchings?.map((item) => [item.variantId, item])
  );
  const liveByDraftId = new Map(
    draft.version.variants.map((variant) => [
      variant.id,
      liveById.get(liveIdByCombination.get(toCombination(variant)) ?? ''),
    ])
  );

  return (
    draft.matchings?.map((item) => {
      const twin = liveByDraftId.get(item.variantId);

      if (!twin || twin.variantId === item.variantId) {
        return item;
      }

      return {
        ...item,
        matching:
          item.matching ??
          (twin.matching && { ...twin.matching, variantId: item.variantId }),
        stockPolicy: inheritPolicy(item, twin),
        ...(!item.matching && twin.matching && { isInherited: true }),
      };
    }) ?? null
  );
}

async function loadVersion(
  masterId: string,
  versionId: string
): Promise<LoadedVersion> {
  const [version, rules] = await Promise.all([
    products.versions.getById(masterId, versionId),
    nullWhenDenied(products.pricing.versions.getRules(versionId)),
  ]);
  const matchings = await nullWhenDenied(
    readMatchings(version.variants.map((variant) => variant.id))
  );

  return { version, rules, matchings };
}

function canEditLive(loaded: LoadedVersion, live: LoadedVersion): boolean {
  return (
    !loaded.version.bulkSessionId &&
    [loaded, live].every(({ version }) => version.fulfillmentKind !== 'digital')
  );
}

export async function loadEditor(
  masterId: string,
  versionId: string | null
): Promise<LoadedEditor | null> {
  const choose = async () =>
    chooseVersion(await products.versions.listByMaster(masterId), versionId);
  const chosen = await choose();

  if (!chosen) {
    return null;
  }

  const { target, active, drafts } = chosen;
  const loaded = await loadVersion(masterId, target.id);
  const live =
    active &&
    (active.id === target.id ? loaded : await loadVersion(masterId, active.id));
  const latest = await choose();

  const isSame =
    latest?.target.id === target.id &&
    latest.target.status === target.status &&
    latest.active?.id === active?.id &&
    loaded.version.status === target.status;

  if (!isSame) {
    throw new Error('the product changed while it was being read');
  }

  if (!live) {
    return loaded;
  }

  if (!canEditLive(loaded, live)) {
    return null;
  }

  return {
    ...loaded,
    matchings:
      loaded === live ? loaded.matchings : inheritMatchings(loaded, live),
    live,
    drafts,
  };
}
