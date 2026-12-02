export type StockLinkMode = 'variant' | 'line';

export interface StockLinkSaveState {
  canSave: boolean;
  hint: string;
}

// 주문 하나의 개별 지정을 지우는 서버 경로가 없어 주문 단위는 비운 채 저장할 수 없다
export function stockLinkSaveState({
  mode,
  voided,
  pickedCount,
  hadLink,
}: {
  mode: StockLinkMode;
  voided: boolean;
  pickedCount: number;
  hadLink: boolean;
}): StockLinkSaveState {
  if (voided || pickedCount > 0) {
    return { canSave: true, hint: '' };
  }

  if (mode === 'line') {
    return {
      canSave: false,
      hint: '이 주문만 다르게 하려면 재고 상품을 하나 이상 넣으세요',
    };
  }

  if (hadLink) {
    return {
      canSave: true,
      hint: '비워서 저장하면 재고 연결 안 됨으로 돌아갑니다',
    };
  }

  return {
    canSave: false,
    hint: '재고 상품을 하나 이상 넣거나 재고 안 쓰는 상품을 고르세요',
  };
}
