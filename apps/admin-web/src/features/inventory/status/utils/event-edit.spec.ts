import {
  adjustEventDetail,
  stockEventDetail,
} from './__fixtures__/stock-event-detail';
import {
  costFromAmount,
  costProblem,
  deletableQuantity,
  editChanges,
  eventReason,
  noteProblem,
  parseNumber,
  quantityEffect,
  quantityProblem,
  rebaseDraft,
  storedText,
} from './event-edit';

const all = { operate: true, adjust: true };
const purchase = stockEventDetail({
  source: 'purchase_order',
  quantity: 7,
  maxQuantity: 10,
});

it('숫자는 쉼표를 빼고 읽고, 숫자가 아니면 null', () => {
  expect(parseNumber(' 1,200 ')).toBe(1200);
  expect(parseNumber('0')).toBe(0);

  for (const text of ['', '-1', '1.5', '열', '99999999999999999999']) {
    expect(parseNumber(text)).toBeNull();
  }
});

describe('수량', () => {
  it('줄이면 취소하는 수량을, 늘리면 더 입고하는 수량을 말한다', () => {
    const event = stockEventDetail();

    expect(quantityEffect(event, 13)).toBe('7개를 취소해요.');
    expect(quantityEffect(event, 25)).toBe(
      '5개를 더 입고해요. 늘어난 수량은 입고존에 들어가요.'
    );
    expect(quantityEffect(event, 20)).toBe('');
  });

  it('선반으로 바로 받은 입고는 늘어난 수량도 받은 자리에 들어간다', () => {
    const event = stockEventDetail({ locationName: 'A-01-02' });

    expect(quantityEffect(event, 25)).toBe(
      '5개를 더 입고해요. 늘어난 수량은 받은 자리에 들어가요.'
    );
    expect(quantityEffect(event, 25, 'w-2')).toContain('입고존에 들어가요.');
  });

  it('발주 입고는 발주에서 바뀌는 수량도 말한다', () => {
    expect(quantityEffect(purchase, 5)).toBe(
      '2개를 취소해요. 발주에서 2개가 다시 미입고로 돌아가요.'
    );
    expect(quantityEffect(purchase, 9)).toBe(
      '2개를 더 입고해요. 늘어난 수량은 입고존에 들어가요. 발주에서 받은 수량도 2개 늘어나요.'
    );
  });

  it('뺀 재고 조정은 수량이 늘면 재고가 줄어든다', () => {
    const down = adjustEventDetail({
      transitionType: 'ADJUST_DOWN',
      quantity: -3,
    });

    expect(quantityEffect(adjustEventDetail(), 5)).toBe('재고가 2개 늘어요.');
    expect(quantityEffect(adjustEventDetail(), 1)).toBe('재고가 2개 줄어요.');
    expect(quantityEffect(down, 5)).toBe('재고가 2개 줄어요.');
    expect(quantityEffect(down, 1)).toBe('재고가 2개 늘어요.');
  });

  it('발주에 남은 수량보다 많이 늘릴 수 없다', () => {
    expect(quantityProblem(purchase, '10', all)).toBeNull();
    expect(quantityProblem(purchase, '11', all)).toBe(
      '발주에 남은 수량은 3개예요. 넘는 수량은 직접 입고로 받아 주세요'
    );
  });

  it('발주 입고를 더 늘릴 수 없으면 남은 수량을 단정하지 않는다', () => {
    expect(quantityProblem({ ...purchase, maxQuantity: 7 }, '8', all)).toBe(
      '지금은 수량을 늘릴 수 없어요. 더 받은 것은 직접 입고로 받아 주세요'
    );
  });

  it('선반에 넣거나 회송한 수량보다 적게 줄일 수 없다', () => {
    expect(
      quantityProblem(
        stockEventDetail({ minQuantity: 5, putawayQty: 2, returnedQty: 3 }),
        '4',
        all
      )
    ).toBe(
      '2개를 이미 선반에 넣고 3개를 이미 회송해서 5개보다 적게 줄일 수 없어요'
    );
    expect(quantityProblem(stockEventDetail(), '0', all)).toBe(
      '1개부터 적을 수 있어요'
    );
    expect(quantityProblem(stockEventDetail(), '', all)).toBe(
      '1개부터 적을 수 있어요'
    );
  });

  it('주문이 잡은 수량 때문이면 주문번호와 할 일을 말한다', () => {
    expect(
      quantityProblem(
        stockEventDetail({
          minQuantity: 5,
          heldBy: [{ orderNo: 'A-1', quantity: 5 }],
        }),
        '4',
        all
      )
    ).toBe(
      '작업 중인 주문 A-1(5개)이 잡고 있어 5개보다 적게 줄일 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요'
    );
  });

  it('받은 자리를 안 쓰면 늘릴 수 없고, 뺀 조정은 남은 재고까지만 늘린다', () => {
    expect(
      quantityProblem(stockEventDetail({ maxQuantity: 20 }), '21', all)
    ).toBe(
      '받은 자리를 지금은 쓰지 않아서 늘릴 수 없어요. 직접 입고로 받아 주세요'
    );
    expect(
      quantityProblem(
        adjustEventDetail({
          transitionType: 'ADJUST_DOWN',
          quantity: -3,
          maxQuantity: 8,
        }),
        '9',
        all
      )
    ).toBe('그 자리에 남은 재고가 모자라서 8개보다 많이 뺄 수 없어요');
  });

  it('operate 만 있으면 입고를 줄일 수만 있다', () => {
    const operate = { operate: true, adjust: false };

    expect(quantityProblem(stockEventDetail(), '13', operate)).toBeNull();
    expect(quantityProblem(stockEventDetail(), '21', operate)).toBe(
      '늘릴 권한이 없어요. 20개까지 적을 수 있어요'
    );
    expect(
      quantityProblem(stockEventDetail(), '13', {
        operate: false,
        adjust: true,
      })
    ).toBe('줄일 권한이 없어요. 20개부터 적을 수 있어요');
  });
});

describe('원가와 금액', () => {
  it('금액을 수량으로 나눠 반올림한 값이 원가다', () => {
    expect(costFromAmount('100,000', '20')).toBe('5,000');
    expect(costFromAmount('100', '3')).toBe('33');
    expect(costFromAmount('200', '3')).toBe('67');
    expect(costFromAmount('', '3')).toBe('');
    expect(costFromAmount('100', '0')).toBe('');
  });

  it('모르는 원가는 비워 둘 수 있고, 적어 둔 원가는 비울 수 없다', () => {
    expect(costProblem(stockEventDetail({ unitCost: null }), '')).toBeNull();
    expect(costProblem(stockEventDetail(), '')).toBe(
      '원가를 숫자로 적어 주세요'
    );
    expect(costProblem(stockEventDetail({ unitCost: null }), '천원')).toBe(
      '원가를 숫자로 적어 주세요'
    );
    expect(costProblem(stockEventDetail(), '0')).toBeNull();
  });
});

describe('보낼 값', () => {
  it('바꾼 항목만 싣고, 같은 값으로 되돌리면 싣지 않는다', () => {
    const event = stockEventDetail({ memo: '눌림' });

    expect(editChanges(event, {})).toEqual({});
    expect(
      editChanges(event, {
        quantity: '20',
        warehouseId: 'w-1',
        supplierId: 's-1',
        cost: '5,000',
        noteStatus: 'none',
        memo: ' 눌림 ',
      })
    ).toEqual({});
    expect(editChanges(event, { quantity: '13', cost: '4,900' })).toEqual({
      quantity: 13,
      unitCost: 4900,
    });
    expect(editChanges(event, { memo: '' })).toEqual({ memo: '' });
  });

  it('뺀 기록도 수량을 부호 없이 견주고 보낸다', () => {
    const down = adjustEventDetail({
      transitionType: 'ADJUST_DOWN',
      quantity: -3,
    });

    expect(editChanges(down, { quantity: '3' })).toEqual({});
    expect(editChanges(down, { quantity: '5' })).toEqual({ quantity: 5 });
  });

  it('모르는 원가를 비워 두거나 고르지 않은 공급처는 보내지 않는다', () => {
    const event = stockEventDetail({ unitCost: null, supplierId: null });

    expect(editChanges(event, { cost: '', supplierId: '' })).toEqual({});
  });

  it('완료한 기록은 미지정에서 시작하고 다시 완료할 때만 보낸다', () => {
    const event = stockEventDetail({ noteStatus: 'done' });

    expect(editChanges(event, { noteStatus: 'none' })).toEqual({});
    expect(editChanges(event, { noteStatus: 'done', memo: '확인' })).toEqual({
      noteStatus: 'done',
      memo: '확인',
    });
  });
});

it('처리완료로 하려면 메모가 있어야 한다', () => {
  const event = stockEventDetail({ memo: '눌림' });

  expect(noteProblem(event, { noteStatus: 'done' })).toBeNull();
  expect(noteProblem(event, { noteStatus: 'done', memo: ' ' })).toBe(
    '작업메모를 적어 주세요'
  );
  expect(noteProblem(event, { memo: '' })).toBeNull();
});

it('남은 수량을 전부 지울 수 있을 때만 지울 수량이 있다', () => {
  expect(deletableQuantity(stockEventDetail())).toBe(20);
  expect(deletableQuantity(stockEventDetail({ cancelableQty: 18 }))).toBeNull();
  expect(deletableQuantity(stockEventDetail({ cancelableQty: 0 }))).toBeNull();
  expect(
    deletableQuantity(stockEventDetail({ deleteLock: '지울 수 없어요.' }))
  ).toBeNull();
  expect(deletableQuantity(adjustEventDetail())).toBe(3);
});

describe('사유', () => {
  it('사람이 적은 사유는 그대로, 기계 값은 사람 말로, 모르는 영문은 숨긴다', () => {
    const reason = (text: string | null) =>
      eventReason(adjustEventDetail({ reason: text }));

    expect(reason('재고조정 · 파손 · 상자 젖음')).toBe(
      '재고조정 · 파손 · 상자 젖음'
    );
    expect(reason('DAMAGE: 상자 젖음')).toBe('상자 젖음');
    expect(reason('Force dispatch: 고객 요청')).toBe('강제 발송 · 고객 요청');
    expect(reason('Stocktaking adjustment +3 (session 1)')).toBeNull();
    expect(reason(null)).toBeNull();
    expect(eventReason(stockEventDetail())).toBeNull();
  });

  it('회송과 적치는 목록이 쓰던 말로 바꾼다', () => {
    expect(
      eventReason(
        adjustEventDetail({ transitionType: 'ADJUST_DOWN', reason: 'RETURN' })
      )
    ).toBe('회송 기록은 취소할 수 없어요');
    expect(
      eventReason(
        adjustEventDetail({
          transitionType: 'MOVE',
          reason: 'putaway_internal_move',
        })
      )
    ).toBe('물류앱 적치에서 취소하는 기록이에요');
  });
});

describe('새로 불러온 값에 적던 값을 옮기기', () => {
  const rights = { operate: true, adjust: true, cost: true, supplier: true };
  const before = stockEventDetail({ memo: '눌림' });
  const rebase = (
    after: Parameters<typeof rebaseDraft>[1],
    draft: Parameters<typeof rebaseDraft>[2],
    held = rights
  ) => rebaseDraft(before, after, draft, held);

  it('원래 값으로 되돌려 둔 칸은 뺀다', () => {
    const { draft, dropped } = rebase(stockEventDetail({ quantity: 15 }), {
      quantity: ' 20 ',
      warehouseId: 'w-1',
      supplierId: 's-1',
      cost: '5000',
      noteStatus: 'none',
      memo: ' 눌림 ',
    });

    expect(draft).toEqual({});
    expect(dropped).toEqual([]);
  });

  it('숫자가 아닌 글자는 적던 대로 둔다', () => {
    expect(
      rebaseDraft(
        stockEventDetail({ unitCost: null }),
        stockEventDetail({ unitCost: null }),
        { cost: 'abc', quantity: '' },
        rights
      ).draft
    ).toEqual({ cost: 'abc', quantity: '' });
  });

  it('잠기거나 권한이 없어진 칸은 버리고 알려 준다', () => {
    const { draft, dropped } = rebase(
      stockEventDetail({ quantityLock: '잠김', warehouseLock: '잠김' }),
      { quantity: '13', warehouseId: 'w-2', supplierId: 's-2', memo: '찢어짐' },
      { ...rights, supplier: false }
    );

    expect(draft).toEqual({ memo: '찢어짐' });
    expect(dropped).toEqual(['quantity', 'warehouseId', 'supplierId']);
  });

  it('둘 다 고친 칸만 골라낸다', () => {
    const { overlaps } = rebase(
      stockEventDetail({ quantity: 15, unitCost: 4000, memo: '눌림' }),
      { quantity: '13', memo: '찢어짐' }
    );

    expect(overlaps).toEqual(['quantity']);
  });

  it('지금 저장된 값을 칸마다 읽기 쉽게 적는다', () => {
    const event = stockEventDetail({ quantity: 1500, noteStatus: 'done' });

    expect(storedText(event, 'quantity')).toBe('지금 저장된 값은 1,500개예요');
    expect(storedText(event, 'cost')).toBe('지금 저장된 값은 5,000원이에요');
    expect(storedText(event, 'warehouseId')).toBe('지금 저장된 값: 부천 창고');
    expect(storedText(event, 'noteStatus')).toBe(
      '지금 저장된 값은 처리완료예요'
    );
    expect(storedText(event, 'memo')).toBe('지금 저장된 메모는 비어 있어요');
    expect(
      storedText({ ...event, transitionType: 'ADJUST_DOWN' }, 'quantity')
    ).toBe('지금 저장된 값은 -1,500개예요');
  });
});
