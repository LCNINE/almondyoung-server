import { eq } from 'drizzle-orm';
import { AnyTx } from '@app/db';
import { ForbiddenError } from '@app/shared';
import { productMasterVersions } from '../../../schema/catalog.schema';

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
