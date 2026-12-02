import { stockLinkSaveState } from './stock-link-rules';

describe('stockLinkSaveState', () => {
  it('재고 상품이 있거나 재고 안 쓰는 상품이면 저장할 수 있다', () => {
    expect(
      stockLinkSaveState({
        mode: 'variant',
        voided: false,
        pickedCount: 1,
        hadLink: false,
      })
    ).toEqual({ canSave: true, hint: '' });
    expect(
      stockLinkSaveState({
        mode: 'variant',
        voided: true,
        pickedCount: 0,
        hadLink: false,
      })
    ).toEqual({ canSave: true, hint: '' });
    expect(
      stockLinkSaveState({
        mode: 'line',
        voided: false,
        pickedCount: 2,
        hadLink: false,
      })
    ).toEqual({ canSave: true, hint: '' });
  });

  it('상품 단위에서 연결이 없던 상품을 비우면 저장할 수 없다', () => {
    expect(
      stockLinkSaveState({
        mode: 'variant',
        voided: false,
        pickedCount: 0,
        hadLink: false,
      })
    ).toEqual({
      canSave: false,
      hint: '재고 상품을 하나 이상 넣거나 재고 안 쓰는 상품을 고르세요',
    });
  });

  it('상품 단위에서 연결이 있던 상품을 비우면 연결 안 됨으로 돌아간다고 알린다', () => {
    expect(
      stockLinkSaveState({
        mode: 'variant',
        voided: false,
        pickedCount: 0,
        hadLink: true,
      })
    ).toEqual({
      canSave: true,
      hint: '비워서 저장하면 재고 연결 안 됨으로 돌아갑니다',
    });
  });

  it('주문 단위는 비운 채 저장할 수 없다', () => {
    expect(
      stockLinkSaveState({
        mode: 'line',
        voided: false,
        pickedCount: 0,
        hadLink: true,
      })
    ).toEqual({
      canSave: false,
      hint: '이 주문만 다르게 하려면 재고 상품을 하나 이상 넣으세요',
    });
  });
});
