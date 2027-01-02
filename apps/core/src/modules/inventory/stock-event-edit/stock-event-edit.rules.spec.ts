import {
  changesOf,
  deniedMessage,
  limitsOf,
  quantityProblem,
  type CurrentStockEvent,
  type StockEventEditFacts,
} from './stock-event-edit.rules';

const receipt = (over: Partial<StockEventEditFacts> = {}): StockEventEditFacts => ({
  kind: 'receipt',
  currentQty: 20,
  source: 'direct',
  hasLocation: true,
  canIncrease: true,
  putawayQty: 0,
  returnedQty: 0,
  putawayToday: false,
  removableQty: 20,
  heldQty: 0,
  heldBy: [],
  purchaseRemaining: null,
  ...over,
});
const adjustment = (kind: 'adjust_up' | 'adjust_down', over: Partial<StockEventEditFacts> = {}) =>
  receipt({ kind, source: null, currentQty: 3, removableQty: 3, ...over });
const HOLDING = { heldQty: 5, heldBy: [{ orderNo: 'A-1', quantity: 5 }] };

const current: CurrentStockEvent = {
  quantity: 20,
  warehouseId: 'old',
  supplierId: 'supplier',
  unitCost: 1200,
  memo: '눌림',
  noteStatus: 'none',
  inProgress: false,
};

describe('권한 표', () => {
  const NONE = { operate: false, adjust: false, cost: false };
  const OPERATE = { ...NONE, operate: true };
  const ADJUST = { ...NONE, adjust: true };

  it.each([
    ['입고 줄이기', { quantity: 13 }, true, OPERATE, ADJUST],
    ['입고 늘리기', { quantity: 25 }, true, ADJUST, OPERATE],
    ['창고 바꾸기', { warehouseId: 'new' }, true, ADJUST, OPERATE],
    ['공급처 바꾸기', { supplierId: 'other' }, true, ADJUST, OPERATE],
    ['재고 조정 줄이기', { quantity: 13 }, false, ADJUST, OPERATE],
    ['재고 조정 늘리기', { quantity: 25 }, false, ADJUST, OPERATE],
    ['메모', { memo: '새 메모' }, true, OPERATE, ADJUST],
    ['재고 조정의 메모', { memo: '새 메모' }, false, OPERATE, ADJUST],
    ['처리중', { inProgress: true }, true, OPERATE, ADJUST],
    ['처리완료', { done: true as const }, true, OPERATE, ADJUST],
    ['원가', { unitCost: 900 }, true, { ...ADJUST, cost: true }, ADJUST],
    ['원가(조회만)', { unitCost: 900 }, true, { ...ADJUST, cost: true }, { ...OPERATE, cost: true }],
  ])('%s', (_name, changes, isReceipt, allowed, denied) => {
    const context = { isReceipt, currentQty: 20 };

    expect(deniedMessage(changes, allowed, context)).toBeNull();
    expect(deniedMessage(changes, denied, context)).toMatch(/권한이 없어요$/);
    expect(deniedMessage(changes, NONE, context)).toMatch(/권한이 없어요$/);
  });

  it('권한 있는 항목과 없는 항목이 섞이면 거절한다', () => {
    expect(deniedMessage({ quantity: 13, supplierId: 'other' }, OPERATE, { isReceipt: true, currentQty: 20 })).toBe(
      '공급처를 고칠 권한이 없어요',
    );
  });
});

describe('changesOf', () => {
  it('안 보낸 값과 지금과 같은 값은 바뀐 것이 아니다', () => {
    expect(changesOf({}, current)).toEqual({});
    expect(
      changesOf(
        {
          quantity: 20,
          warehouseId: 'OLD',
          supplierId: 'supplier',
          unitCost: 1200,
          memo: ' 눌림 ',
          noteStatus: 'none',
        },
        current,
      ),
    ).toEqual({});
  });

  it('바뀐 값만 고르고 메모는 앞뒤 빈칸을 뺀다', () => {
    expect(
      changesOf(
        {
          quantity: 13,
          warehouseId: 'new',
          supplierId: 'other',
          unitCost: 0,
          memo: ' 다시 셈 ',
          noteStatus: 'in_progress',
        },
        current,
      ),
    ).toEqual({
      quantity: 13,
      warehouseId: 'new',
      supplierId: 'other',
      unitCost: 0,
      memo: '다시 셈',
      inProgress: true,
    });
    expect(changesOf({ memo: '  ' }, current)).toEqual({ memo: null });
  });

  it('처리완료는 메모가 남아 있거나 아직 완료한 적이 없으면 바뀐 것이다', () => {
    expect(changesOf({ noteStatus: 'done' }, current)).toEqual({ done: true });
    expect(changesOf({ noteStatus: 'done' }, { ...current, memo: null })).toEqual({ done: true });
    expect(changesOf({ noteStatus: 'done' }, { ...current, memo: null, noteStatus: 'done' })).toEqual({});
  });
});

describe('입고 한도', () => {
  it('손대지 않은 직접 입고는 1개까지 줄이고 얼마든지 늘린다', () => {
    const facts = receipt();

    expect(limitsOf(facts)).toEqual({
      minQuantity: 1,
      maxQuantity: null,
      quantityLock: null,
      warehouseLock: null,
      deleteLock: null,
    });
    expect(quantityProblem(1, facts)).toBeNull();
    expect(quantityProblem(500, facts)).toBeNull();
    expect(quantityProblem(0, facts)).toBe('1개부터 적을 수 있어요');
  });

  it.each([
    [{ putawayQty: 2, removableQty: 18 }, 2, '2개를 이미 선반에 넣어서'],
    [{ returnedQty: 3, removableQty: 17 }, 3, '3개를 이미 회송해서'],
    [{ putawayQty: 2, returnedQty: 3, removableQty: 15 }, 5, '2개를 이미 선반에 넣고 3개를 이미 회송해서'],
  ])('%j 이면 %i개까지 줄이고 창고를 잠근다', (over, min, why) => {
    const facts = receipt(over);

    expect(limitsOf(facts)).toMatchObject({ minQuantity: min, warehouseLock: `${why} 창고를 바꿀 수 없어요.` });
    expect(quantityProblem(min, facts)).toBeNull();
    expect(quantityProblem(min - 1, facts)).toBe(`${why} ${min}개보다 적게 줄일 수 없어요`);
  });

  it('작업 중인 주문이 잡으면 그 수량까지만 줄이고 창고와 삭제를 막는다', () => {
    const facts = receipt({ ...HOLDING, removableQty: 15 });

    expect(quantityProblem(4, facts)).toBe(
      '작업 중인 주문 A-1(5개)이 잡고 있어 5개보다 적게 줄일 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요',
    );
    expect(limitsOf(facts)).toMatchObject({
      minQuantity: 5,
      warehouseLock:
        '작업 중인 주문 A-1(5개)이 잡고 있어 창고를 바꿀 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요.',
      deleteLock: '작업 중인 주문 A-1(5개)이 잡고 있어 삭제할 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요.',
    });
  });

  it('주문번호를 모르거나 주문이 여럿이어도 모두 적는다', () => {
    const heldBy = [
      { orderNo: null, quantity: 2 },
      { orderNo: 'A-1', quantity: 3 },
    ];

    expect(quantityProblem(4, receipt({ heldQty: 5, heldBy, removableQty: 15 }))).toContain(
      '작업 중인 주문 번호 없음(2개), A-1(3개)이 잡고 있어',
    );
  });

  it('그 자리의 재고가 모자라면 남은 만큼만 줄인다', () => {
    const facts = receipt({ removableQty: 4 });

    expect(quantityProblem(15, facts)).toBe('그 자리에 남은 재고가 모자라서 16개보다 적게 줄일 수 없어요');
    expect(limitsOf(facts)).toMatchObject({
      minQuantity: 16,
      warehouseLock: '그 자리에 남은 재고가 모자라서 창고를 바꿀 수 없어요.',
      deleteLock: '그 자리에 남은 재고가 모자라서 삭제할 수 없어요.',
    });
  });

  it('선반에 넣은 것이 있어도 막는 것이 재고 부족이면 그 까닭을 적는다', () => {
    expect(quantityProblem(3, receipt({ putawayQty: 2, removableQty: 4 }))).toBe(
      '그 자리에 남은 재고가 모자라서 16개보다 적게 줄일 수 없어요',
    );
  });

  it('발주 입고는 발주에 남은 수량까지만 늘린다', () => {
    const facts = receipt({ source: 'purchase_order', currentQty: 7, removableQty: 7, purchaseRemaining: 3 });

    expect(limitsOf(facts).maxQuantity).toBe(10);
    expect(quantityProblem(10, facts)).toBeNull();
    expect(quantityProblem(11, facts)).toBe('발주에 남은 수량은 3개예요. 넘는 수량은 직접 입고로 받아 주세요');
  });

  it('받은 자리를 안 쓰면 늘릴 수만 없다', () => {
    const facts = receipt({ canIncrease: false });

    expect(limitsOf(facts)).toMatchObject({ minQuantity: 1, maxQuantity: 20, quantityLock: null });
    expect(quantityProblem(13, facts)).toBeNull();
    expect(quantityProblem(21, facts)).toBe('받은 자리를 지금은 쓰지 않아서 늘릴 수 없어요. 직접 입고로 받아 주세요');
  });

  it('선적 상자 입고는 수량, 창고, 삭제를 모두 잠근다', () => {
    const facts = receipt({ source: 'inbound_shipment' });

    expect(limitsOf(facts)).toEqual({
      minQuantity: 20,
      maxQuantity: 20,
      quantityLock: '상자로 받은 입고라 수량을 바꿀 수 없어요.',
      warehouseLock: '상자로 받은 입고라 창고를 바꿀 수 없어요.',
      deleteLock: '상자로 받은 입고라 물류앱에서 상자째 취소해야 해요.',
    });
    expect(quantityProblem(19, facts)).toBe('상자로 받은 입고라 수량을 바꿀 수 없어요.');
  });

  it('자리를 알 수 없으면 수량을 잠근다', () => {
    expect(limitsOf(receipt({ hasLocation: false }))).toMatchObject({
      minQuantity: 20,
      maxQuantity: 20,
      quantityLock: '자리를 알 수 없는 기록이라 수량을 바꿀 수 없어요.',
    });
  });

  it('삭제를 막는 이유', () => {
    const deleteLock = (over: Partial<StockEventEditFacts>) => limitsOf(receipt(over)).deleteLock;

    expect(deleteLock({ putawayQty: 2, removableQty: 18, putawayToday: true })).toBe(
      '2개를 이미 선반에 넣어서 삭제할 수 없어요. 삭제하려면 물류앱에서 적치를 먼저 취소해 주세요.',
    );
    expect(deleteLock({ putawayQty: 2, removableQty: 18 })).toBe(
      '2개를 이미 선반에 넣어서 삭제할 수 없어요. 적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요.',
    );
    expect(deleteLock({ putawayQty: 2, returnedQty: 3, removableQty: 15 })).toBe(
      '3개를 이미 회송해서 삭제할 수 없어요.',
    );
  });
});

describe('재고 조정 한도', () => {
  it('늘린 기록은 그 자리에 남은 만큼만 줄이고, 창고는 못 바꾼다', () => {
    expect(limitsOf(adjustment('adjust_up'))).toEqual({
      minQuantity: 1,
      maxQuantity: null,
      quantityLock: null,
      warehouseLock: '재고 조정 기록은 창고를 바꿀 수 없어요.',
      deleteLock: null,
    });

    const short = adjustment('adjust_up', { removableQty: 1 });
    expect(quantityProblem(1, short)).toBe('그 자리에 남은 재고가 모자라서 2개보다 적게 줄일 수 없어요');
    expect(limitsOf(short).deleteLock).toBe('그 자리에 남은 재고가 모자라서 삭제할 수 없어요.');
  });

  it('뺀 기록은 줄이고 지우는 데 제한이 없고, 더 빼는 것은 남은 재고까지다', () => {
    const facts = adjustment('adjust_down', { removableQty: 4 });

    expect(limitsOf(facts)).toMatchObject({ minQuantity: 1, maxQuantity: 7, deleteLock: null });
    expect(quantityProblem(1, facts)).toBeNull();
    expect(quantityProblem(8, facts)).toBe('그 자리에 남은 재고가 모자라서 7개보다 많이 뺄 수 없어요');
    expect(quantityProblem(8, { ...facts, ...HOLDING })).toBe(
      '작업 중인 주문 A-1(5개)이 잡고 있어 7개보다 많이 뺄 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요',
    );
  });
});

it('출고와 이동은 수량, 창고, 삭제를 모두 잠근다', () => {
  const lock = '이 기록은 수정할 수 없어요';

  expect(limitsOf(receipt({ kind: 'readonly', source: null, currentQty: 4 }))).toEqual({
    minQuantity: 4,
    maxQuantity: 4,
    quantityLock: lock,
    warehouseLock: lock,
    deleteLock: lock,
  });
});
