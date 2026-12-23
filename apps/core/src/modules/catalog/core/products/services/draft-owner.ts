import { eq, inArray } from 'drizzle-orm';
import { AnyTx } from '@app/db';
import { ForbiddenError } from '@app/shared';
import { productMasterVariants, productMasterVersions } from '../../../schema/catalog.schema';
import { lockProductMasters } from './product-master-lock';

export class DraftOwnedByOtherError extends ForbiddenError {
  constructor() {
    super('다른 직원이 작성하던 상품입니다. 이어서 작성하기를 누른 뒤 고쳐 주세요.');
  }

  getErrorCode(): string {
    return 'DRAFT_OWNED_BY_OTHER';
  }
}

export function isOwnedByOther(draftOwnerId: string | null | undefined, editorId: string | undefined): boolean {
  return Boolean(editorId) && Boolean(draftOwnerId) && draftOwnerId !== editorId;
}

export async function assertDraftEditor(
  tx: Pick<AnyTx, 'select'>,
  versionId: string,
  editorId: string | undefined,
): Promise<void> {
  if (!editorId) {
    return;
  }

  const [version] = await tx
    .select({ draftOwnerId: productMasterVersions.draftOwnerId })
    .from(productMasterVersions)
    .where(eq(productMasterVersions.id, versionId))
    .limit(1);

  if (isOwnedByOther(version?.draftOwnerId, editorId)) {
    throw new DraftOwnedByOtherError();
  }
}

export async function lockMastersOfVariants(tx: Pick<AnyTx, 'select'>, variantIds: string[]): Promise<void> {
  if (variantIds.length === 0) {
    return;
  }

  const masters = await tx
    .select({ masterId: productMasterVariants.masterId })
    .from(productMasterVariants)
    .where(inArray(productMasterVariants.variantId, variantIds));

  await lockProductMasters(
    tx,
    masters.map((master) => master.masterId),
  );
}

export async function assertDraftOnlyVariantsEditor(
  tx: Pick<AnyTx, 'select'>,
  variantIds: string[],
  editorId: string | undefined,
): Promise<void> {
  if (!editorId || variantIds.length === 0) {
    return;
  }

  const rows = await tx
    .select({
      variantId: productMasterVariants.variantId,
      status: productMasterVersions.status,
      draftOwnerId: productMasterVersions.draftOwnerId,
    })
    .from(productMasterVariants)
    .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
    .where(inArray(productMasterVariants.variantId, variantIds));
  const isOpen = new Map<string, boolean>();

  for (const row of rows) {
    const open = row.status !== 'draft' || !isOwnedByOther(row.draftOwnerId, editorId);

    isOpen.set(row.variantId, (isOpen.get(row.variantId) ?? false) || open);
  }

  if ([...isOpen.values()].some((open) => !open)) {
    throw new DraftOwnedByOtherError();
  }
}
