import { selectArrivalById } from './detail-selection-model';

describe('입고 상세 선택은 최신 목록 행을 따른다', () => {
  it('같은 document ID가 refetch되면 새 잔량이 든 행을 반환하고 사라지면 null이다', () => {
    const before = { documentId: 'po-1', outstandingQty: 10 };
    const after = { documentId: 'po-1', outstandingQty: 4 };

    expect(selectArrivalById([after], before.documentId)).toBe(after);
    expect(selectArrivalById([], before.documentId)).toBeNull();
  });
});
