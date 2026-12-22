import { products } from '@/lib/api/domains';
import { matchingClient } from '@/lib/api/domains/matching/matching.client';
import { parseServerError } from '@/lib/api/server-error';
import { usesEditorScreen } from '../model/editor-screen';
import type { LoadedEditor } from './save-plan';

const MATCHING_READ_LIMIT = 500;

async function nullWhenDenied<T>(request: Promise<T>): Promise<T | null> {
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

export async function loadEditor(
  masterId: string,
  versionId: string
): Promise<LoadedEditor | null> {
  const isEligible = async () =>
    usesEditorScreen(await products.versions.listByMaster(masterId), versionId);

  if (!(await isEligible())) {
    return null;
  }

  const [version, rules] = await Promise.all([
    products.versions.getById(masterId, versionId),
    nullWhenDenied(products.pricing.versions.getRules(versionId)),
  ]);

  if (version.status !== 'draft') {
    return null;
  }

  const matchings = await nullWhenDenied(
    readMatchings(version.variants.map((variant) => variant.id))
  );

  return (await isEligible()) ? { version, rules, matchings } : null;
}
