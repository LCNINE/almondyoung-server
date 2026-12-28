import { products } from '@/lib/api/domains';
import { findOwnerId } from '../model/editor-screen';

type Draft = {
  masterId: string;
  versionId: string;
  ownerId: string | null | undefined;
};

export async function removeDraft(
  { masterId, versionId, ownerId }: Draft,
  deleteDraft: (draft: {
    masterId: string;
    versionId: string;
  }) => Promise<unknown>
) {
  const versions = await products.versions.listByMaster(masterId);

  if (!ownerId || findOwnerId(versions, versionId) !== ownerId) {
    throw new Error(
      '그 사이 작성하는 직원이 바뀌어서 지우지 않았어요. 상품을 다시 열어 주세요.'
    );
  }

  await deleteDraft({ masterId, versionId });
}
