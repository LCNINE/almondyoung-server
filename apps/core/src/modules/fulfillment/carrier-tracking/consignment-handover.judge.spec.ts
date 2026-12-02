import {
  handoverStateOf,
  staleAttemptIdsOf,
  withHandovers,
  type ConsignmentHandoverFact,
} from './consignment-handover.judge';

const fact = (o: Partial<ConsignmentHandoverFact>): ConsignmentHandoverFact => ({
  dispatchAttemptId: 'a-current',
  shipmentId: 's-1',
  salesOrderIds: ['o-1'],
  trackingNo: '900000000002',
  handedOverAt: new Date('2026-01-05T03:00:00Z'),
  recordedBy: 'u-1',
  ...o,
});
const box = { shipmentId: 's-1', handoverDispatchAttemptId: 'a-current' };

describe('위탁 송장 전달 상태', () => {
  it('알릴 번호가 정해지지 않은 상자는 기록이 있어도 전달 여부를 따지지 않는다', () => {
    expect(handoverStateOf({ ...box, handoverDispatchAttemptId: null }, [fact({})])).toEqual({ state: 'undetermined' });
  });

  it('기록이 없으면 아직 알리지 않았다', () => {
    expect(handoverStateOf(box, [])).toEqual({ state: 'not_handed' });
  });

  it('지금 번호를 알린 기록이 있으면 알렸다', () => {
    const f = fact({});
    expect(handoverStateOf(box, [f])).toEqual({ state: 'handed', last: f });
  });

  it('이 상자의 옛 번호만 알렸으면(되돌림·재발급) 정정해야 한다', () => {
    const old = fact({ dispatchAttemptId: 'a-old', trackingNo: '900000000001' });
    expect(handoverStateOf(box, [old])).toEqual({ state: 'correction_needed', lastOld: old });
  });

  it('옛 번호를 알린 뒤 지금 번호도 알렸으면 정정이 끝났다', () => {
    const old = fact({ dispatchAttemptId: 'a-old', handedOverAt: new Date('2026-01-05T01:00:00Z') });
    const now = fact({ handedOverAt: new Date('2026-01-05T02:00:00Z') });
    expect(handoverStateOf(box, [old, now])).toEqual({ state: 'handed', last: now });
  });

  it('두 담당자가 같은 번호를 알리면 가장 늦은 기록을 보인다', () => {
    const first = fact({ recordedBy: 'u-1', handedOverAt: new Date('2026-01-05T01:00:00Z') });
    const second = fact({ recordedBy: 'u-2', handedOverAt: new Date('2026-01-05T01:05:00Z') });
    expect(handoverStateOf(box, [second, first])).toEqual({ state: 'handed', last: second });
  });

  it('다른 상자의 기록은 이 상자의 전달 상태를 바꾸지 않는다', () => {
    const otherBox = fact({ shipmentId: 's-old', dispatchAttemptId: 'a-x' });
    expect(handoverStateOf(box, [otherBox])).toEqual({ state: 'not_handed' });
  });
});

describe('기록 시점에 바뀐 번호', () => {
  it('지금 알릴 번호가 아닌 출고를 골라낸다', () => {
    expect(
      staleAttemptIdsOf(
        ['a-1', 'a-old', 'a-1'],
        [{ handoverDispatchAttemptId: 'a-1' }, { handoverDispatchAttemptId: null }],
      ),
    ).toEqual(['a-old']);
  });
});

describe('조회 응답의 상자별 전달 상태', () => {
  const summary = (shipmentId: string, handoverDispatchAttemptId: string | null) => ({
    shipmentId,
    orderNos: [],
    handoverDispatchAttemptId,
    attention: null,
  });
  const record = (f: ConsignmentHandoverFact) => ({
    dispatchAttemptId: f.dispatchAttemptId,
    shipmentId: f.shipmentId,
    trackingNo: f.trackingNo,
    handedOverAt: f.handedOverAt,
    recordedBy: f.recordedBy,
  });
  const other = (shipmentId: string, dispatchAttemptId: string, at: string) => ({
    shipmentId,
    dispatchAttemptId,
    trackingNo: `T-${shipmentId}`,
    handedOverAt: new Date(at),
  });

  it('상자 순서를 지키고 상자마다 전달 상태와 같은 주문의 다른 상자 기록을 붙인다', () => {
    const views = withHandovers(
      [summary('s-new', 'a-new'), summary('s-1', 'a-current')],
      {
        own: [record(fact({}))],
        sameOrder: new Map([
          ['s-new', { records: [other('s-old', 'a-old', '2026-01-05T03:00:00Z')], truncated: false }],
        ]),
      },
      new Set(['a-new', 'a-current']),
      new Set(['s-new', 's-1', 's-old']),
    );
    expect(views.map((v) => [v.shipmentId, v.handover.state, v.sameOrderHandoversTruncated])).toEqual([
      ['s-new', 'not_handed', false],
      ['s-1', 'handed', false],
    ]);
    expect(views[0].sameOrderHandovers).toEqual([
      {
        shipmentId: 's-old',
        trackingNo: 'T-s-old',
        handedOverAt: new Date('2026-01-05T03:00:00Z'),
        numberNowValid: false,
      },
    ]);
    expect(views[1].sameOrderHandovers).toEqual([]);
    // 응답 기록은 번호·시각·기록자만 — 판매주문 id·상자 id 는 싣지 않는다
    expect(views[1].handover).toEqual({
      state: 'handed',
      last: {
        dispatchAttemptId: 'a-current',
        trackingNo: '900000000002',
        handedOverAt: fact({}).handedOverAt,
        recordedBy: 'u-1',
      },
    });
  });

  it('(상자, 출고)마다 가장 늦은 기록만 받아도 옛 번호만 알린 상자는 정정 필요다', () => {
    const lastOld = fact({ dispatchAttemptId: 'a-old', handedOverAt: new Date('2026-01-05T05:00:00Z') });
    const [view] = withHandovers(
      [summary('s-1', 'a-current')],
      { own: [record(lastOld)], sameOrder: new Map() },
      new Set(['a-current']),
      new Set(['s-1']),
    );
    expect(view.handover).toEqual({
      state: 'correction_needed',
      lastOld: {
        dispatchAttemptId: 'a-old',
        trackingNo: '900000000002',
        handedOverAt: lastOld.handedOverAt,
        recordedBy: 'u-1',
      },
    });
  });

  it('상한을 넘은 같은 주문 기록은 넘쳤다고 표시하고, 다른 화주 상자 기록은 걸러도 표시를 지우지 않는다', () => {
    const [view] = withHandovers(
      [summary('s-1', 'a-current')],
      {
        own: [],
        sameOrder: new Map([
          [
            's-1',
            {
              records: [other('s-2', 'a-2', '2026-01-05T03:00:00Z'), other('s-x', 'a-x', '2026-01-05T04:00:00Z')],
              truncated: true,
            },
          ],
        ]),
      },
      new Set(['a-current', 'a-2']),
      new Set(['s-1', 's-2']),
    );
    expect(view.sameOrderHandovers.map((h) => [h.shipmentId, h.numberNowValid])).toEqual([['s-2', true]]);
    expect(view.sameOrderHandoversTruncated).toBe(true);
  });

  it('판매주문을 모르는 상자는 같은 주문 기록이 없고 넘침 표시도 없다', () => {
    const [view] = withHandovers([summary('s-9', null)], { own: [], sameOrder: new Map() }, new Set(), new Set());
    expect(view).toMatchObject({
      handover: { state: 'undetermined' },
      sameOrderHandovers: [],
      sameOrderHandoversTruncated: false,
    });
  });
});
