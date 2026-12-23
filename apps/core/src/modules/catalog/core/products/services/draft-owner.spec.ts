import { assertDraftEditor, DraftOwnedByOtherError, isOwnedByOther } from './draft-owner';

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
