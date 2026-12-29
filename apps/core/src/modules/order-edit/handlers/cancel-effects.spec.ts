import { cancelEffects, CancelPreviewFacts, formatWon, uploadedWaybillsOf } from './cancel-effects';

const base: CancelPreviewFacts = {
  route: 'command',
  scope: 'partial',
  convertedFromFull: false,
  lines: [],
  alreadyRefundedAmount: null,
  coreEstimate: null,
  livePrints: 0,
  boxesInWork: 0,
  uploadedWaybills: null,
};

describe('cancelEffects', () => {
  it('tells a medusa customer refund goes back automatically', () => {
    const effects = cancelEffects({ ...base, route: 'command' });
    expect(effects).toEqual([
      {
        text: '결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요',
        tone: 'loss',
      },
    ]);
  });

  it('subtracts an already refunded amount', () => {
    const effects = cancelEffects({ ...base, route: 'command', alreadyRefundedAmount: 3000 });
    expect(effects).toEqual([
      { text: '결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요', tone: 'loss' },
      { text: '이미 돌려준 3,000원은 자동 환불에서 뺍니다', tone: 'neutral' },
    ]);
  });

  it('shows the manual transfer estimate for a partial manual cancel', () => {
    const effects = cancelEffects({ ...base, route: 'core', coreEstimate: 12500 });
    expect(effects).toEqual([
      {
        text: '송금 대기 12,500원(추정)이 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요',
        tone: 'loss',
      },
    ]);
  });

  it('asks for a refund decision on a full manual cancel', () => {
    const effects = cancelEffects({ ...base, route: 'core', scope: 'full', coreEstimate: null });
    expect(effects).toEqual([
      { text: '주문 전체를 취소합니다', tone: 'neutral' },
      {
        text: '환불 결정 대기로 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요',
        tone: 'loss',
      },
    ]);
  });

  it('warns about prints and boxes in work', () => {
    const effects = cancelEffects({ ...base, route: 'core', livePrints: 2, boxesInWork: 1 });
    expect(effects).toEqual([
      { text: '환불 결정 대기로 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요', tone: 'loss' },
      { text: '인쇄물 2건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다', tone: 'loss' },
      {
        text: '송장·작업이 걸린 상자 1개는 송장을 무효로 하고 취소합니다 — 배치 작업 중이면 작업에서 빠진 뒤 끝납니다',
        tone: 'loss',
      },
    ]);
  });

  it('says there is no money for core-added lines', () => {
    const effects = cancelEffects({
      ...base,
      route: 'free',
      lines: [{ productName: '샘플', quantity: 1 }],
      livePrints: 1,
      boxesInWork: 1,
    });
    expect(effects).toEqual([
      { text: '샘플 1개를 취소합니다', tone: 'neutral' },
      { text: '더한 줄이라 돌려줄 돈이 없습니다', tone: 'neutral' },
      { text: '인쇄물 1건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다', tone: 'loss' },
      {
        text: '송장·작업이 걸린 상자 1개는 송장을 무효로 하고 취소합니다 — 배치 작업 중이면 작업에서 빠진 뒤 끝납니다',
        tone: 'loss',
      },
    ]);
    expect(effects.some((effect) => effect.text.includes('환불'))).toBe(false);
  });

  it('warns when a selected line is on a sellmate waybill', () => {
    const effects = cancelEffects({
      ...base,
      uploadedWaybills: {
        shippedLines: [
          { productName: '아몬드', quantity: 2 },
          { productName: '호두', quantity: 1 },
        ],
        unknownCount: 0,
      },
    });
    expect(effects[0]).toEqual({
      text: '셀메이트 송장에 담긴 상품입니다 — 아몬드 2개, 호두 1개. 이미 나갔는지 확인하세요. 취소해도 보낸 물건은 돌아오지 않습니다',
      tone: 'loss',
    });
  });

  it('says so when a sellmate waybill does not tell its contents', () => {
    const effects = cancelEffects({ ...base, uploadedWaybills: { shippedLines: [], unknownCount: 2 } });
    expect(effects[0]).toEqual({
      text: '셀메이트 송장 2건은 담긴 상품을 알 수 없습니다. 고른 상품이 이미 나갔는지 확인하세요',
      tone: 'loss',
    });
  });

  it('says the selected lines are not on the sellmate waybills', () => {
    const effects = cancelEffects({ ...base, uploadedWaybills: { shippedLines: [], unknownCount: 0 } });
    expect(effects[0]).toEqual({ text: '고른 상품은 셀메이트 송장에 담겨 있지 않습니다', tone: 'neutral' });
  });

  it('orders effects as listed', () => {
    const effects = cancelEffects({
      route: 'command',
      scope: 'full',
      convertedFromFull: true,
      lines: [
        { productName: '아몬드', quantity: 2 },
        { productName: '호두', quantity: 1 },
      ],
      alreadyRefundedAmount: 1000,
      coreEstimate: null,
      livePrints: 3,
      boxesInWork: 2,
      uploadedWaybills: { shippedLines: [{ productName: '호두', quantity: 1 }], unknownCount: 0 },
    });
    expect(effects.map((e) => e.text)).toEqual([
      '주문 전체를 취소합니다',
      '이미 나간 상품이 있어 남은 것만 취소합니다',
      '아몬드 2개를 취소합니다',
      '호두 1개를 취소합니다',
      '셀메이트 송장에 담긴 상품입니다 — 호두 1개. 이미 나갔는지 확인하세요. 취소해도 보낸 물건은 돌아오지 않습니다',
      '결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요',
      '이미 돌려준 1,000원은 자동 환불에서 뺍니다',
      '인쇄물 3건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다',
      '송장·작업이 걸린 상자 2개는 송장을 무효로 하고 취소합니다 — 배치 작업 중이면 작업에서 빠진 뒤 끝납니다',
    ]);
  });

  it('formats won with thousands separators', () => {
    expect(formatWon(0)).toBe('0원');
    expect(formatWon(999)).toBe('999원');
    expect(formatWon(1000)).toBe('1,000원');
    expect(formatWon(1234567)).toBe('1,234,567원');
  });
});

describe('uploadedWaybillsOf', () => {
  const line = { salesOrderLineId: 'a', productName: '아몬드', quantity: 1, remaining: 3 };

  it('is null without a waybill or without a bought line', () => {
    expect(uploadedWaybillsOf([line], [])).toBeNull();
    expect(uploadedWaybillsOf([], [{ id: 'w', items: [] }])).toBeNull();
  });

  it('counts only the quantity that reaches into what was sent', () => {
    const sent = [{ id: 'w', items: [{ salesOrderLineId: 'a', quantity: 2 }] }];
    expect(uploadedWaybillsOf([line], sent)).toEqual({ shippedLines: [], unknownCount: 0 });
    expect(uploadedWaybillsOf([{ ...line, quantity: 3 }], sent)).toEqual({
      shippedLines: [{ productName: '아몬드', quantity: 2 }],
      unknownCount: 0,
    });
  });

  it('adds the same line over waybills and never exceeds the cancelled quantity', () => {
    const sent = [
      { id: 'w1', items: [{ salesOrderLineId: 'a', quantity: 2 }] },
      { id: 'w2', items: [{ salesOrderLineId: 'a', quantity: 2 }] },
    ];
    expect(uploadedWaybillsOf([line], sent)).toEqual({
      shippedLines: [{ productName: '아몬드', quantity: 1 }],
      unknownCount: 0,
    });
  });

  it('counts waybills whose contents are unknown', () => {
    expect(uploadedWaybillsOf([line], [{ id: 'w', items: [] }])).toEqual({ shippedLines: [], unknownCount: 1 });
  });
});
