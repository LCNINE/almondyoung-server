jest.mock('./product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));

import {
  assertDraftEditor,
  assertDraftOnlyVariantsEditor,
  DraftOwnedByOtherError,
  isOwnedByOther,
  lockMastersOfVariants,
} from './draft-owner';
import { lockProductMasters } from './product-master-lock';

function txWith(rows: { draftOwnerId: string | null }[]) {
  const select = jest.fn(() => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }));

  return { select };
}

describe('isOwnedByOther', () => {
  it('작성자가 있고 요청한 사람과 다를 때만 남의 것이다', () => {
    expect(isOwnedByOther('owner', 'other')).toBe(true);
    expect(isOwnedByOther('owner', 'owner')).toBe(false);
    expect(isOwnedByOther(null, 'other')).toBe(false);
  });

  it('요청한 사람을 모르는 작업(일괄 등록, 내부 작업)은 막지 않는다', () => {
    expect(isOwnedByOther('owner', undefined)).toBe(false);
  });
});

describe('assertDraftEditor', () => {
  it('다른 직원이 작성하던 상품이면 이어받으라는 문구와 코드로 거절한다', async () => {
    const result = assertDraftEditor(txWith([{ draftOwnerId: 'owner' }]), 'version', 'other');

    await expect(result).rejects.toBeInstanceOf(DraftOwnedByOtherError);
    await expect(result).rejects.toMatchObject({
      message: '다른 직원이 작성하던 상품입니다. 이어서 작성하기를 누른 뒤 고쳐 주세요.',
    });
    expect(new DraftOwnedByOtherError().getErrorCode()).toBe('DRAFT_OWNED_BY_OTHER');
    expect(new DraftOwnedByOtherError().getHttpStatus()).toBe(403);
  });

  it('내 것이거나 작성자가 없으면 통과한다', async () => {
    await expect(assertDraftEditor(txWith([{ draftOwnerId: 'owner' }]), 'version', 'owner')).resolves.toBeUndefined();
    await expect(assertDraftEditor(txWith([{ draftOwnerId: null }]), 'version', 'other')).resolves.toBeUndefined();
  });

  it('요청한 사람을 모르면 읽지도 않는다', async () => {
    const tx = txWith([{ draftOwnerId: 'owner' }]);

    await expect(assertDraftEditor(tx, 'version', undefined)).resolves.toBeUndefined();
    expect(tx.select).not.toHaveBeenCalled();
  });
});

describe('assertDraftOnlyVariantsEditor', () => {
  type Row = { variantId: string; status: string; draftOwnerId: string | null };

  function txWithVersions(rows: Row[]) {
    const select = jest.fn(() => ({ from: () => ({ innerJoin: () => ({ where: async () => rows }) }) }));

    return { select };
  }

  it('다른 직원의 드래프트에만 있는 옵션이면 거절한다', async () => {
    const tx = txWithVersions([{ variantId: 'draft-only', status: 'draft', draftOwnerId: 'owner' }]);

    await expect(assertDraftOnlyVariantsEditor(tx, ['draft-only'], 'former')).rejects.toBeInstanceOf(
      DraftOwnedByOtherError,
    );
  });

  it('판매 중이거나 지난 버전에도 있는 옵션은 따지지 않는다', async () => {
    const tx = txWithVersions([
      { variantId: 'shared', status: 'draft', draftOwnerId: 'owner' },
      { variantId: 'shared', status: 'active', draftOwnerId: null },
      { variantId: 'old', status: 'inactive', draftOwnerId: null },
    ]);

    await expect(assertDraftOnlyVariantsEditor(tx, ['shared', 'old'], 'former')).resolves.toBeUndefined();
  });

  it('내 드래프트나 작성자 없는 드래프트에 있으면 통과한다', async () => {
    const tx = txWithVersions([
      { variantId: 'mine', status: 'draft', draftOwnerId: 'me' },
      { variantId: 'free', status: 'draft', draftOwnerId: null },
      { variantId: 'both', status: 'draft', draftOwnerId: 'owner' },
      { variantId: 'both', status: 'draft', draftOwnerId: 'me' },
    ]);

    await expect(assertDraftOnlyVariantsEditor(tx, ['mine', 'free', 'both'], 'me')).resolves.toBeUndefined();
  });

  it('여러 옵션 가운데 하나라도 남의 드래프트에만 있으면 전부 거절한다', async () => {
    const tx = txWithVersions([
      { variantId: 'mine', status: 'draft', draftOwnerId: 'me' },
      { variantId: 'theirs', status: 'draft', draftOwnerId: 'owner' },
    ]);

    await expect(assertDraftOnlyVariantsEditor(tx, ['mine', 'theirs'], 'me')).rejects.toBeInstanceOf(
      DraftOwnedByOtherError,
    );
  });

  it('요청한 사람을 모르는 작업은 읽지도 않는다', async () => {
    const tx = txWithVersions([{ variantId: 'draft-only', status: 'draft', draftOwnerId: 'owner' }]);

    await expect(assertDraftOnlyVariantsEditor(tx, ['draft-only'], undefined)).resolves.toBeUndefined();
    expect(tx.select).not.toHaveBeenCalled();
  });
});

describe('lockMastersOfVariants', () => {
  it('옵션이 든 상품을 모두 찾아 잠근다', async () => {
    const tx = {
      select: jest.fn(() => ({ from: () => ({ where: async () => [{ masterId: 'm1' }, { masterId: 'm1' }] }) })),
    };

    await lockMastersOfVariants(tx, ['variant']);

    expect(lockProductMasters).toHaveBeenCalledWith(tx, ['m1', 'm1']);
  });
});
