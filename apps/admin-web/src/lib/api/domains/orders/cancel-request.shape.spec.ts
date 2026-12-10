import {
  cancelActionOf,
  cancelRequestOnLine,
  cancelRequestFromAmendment,
  cancelRequestLine,
  cancelRequestToast,
  MANUAL_REFUND_CONFIRM_TEXT,
  settlementActionsOf,
  settlementLabel,
  settlementReason,
  settlementTiming,
  toSettlementView,
  type SettlementView,
  isCancelRequested,
  toCancelRequestView,
  asksAlreadyRefunded,
  awaitsSettlementResult,
  parseAlreadyRefunded,
  manualRefundTodo,
  settlementAlert,
} from './cancel-request.shape';
import { pendingCancellationItems } from './pending-cancellation.shape';

const view = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  status: 'settling',
  scope: 'partial',
  convertedFromFull: false,
  requestedAt: '2026-10-07T00:00:00.000Z',
  rejection: null,
  outcome: null,
  settlement: null,
  refundMode: null,
  lines: [],
  ...over,
});

describe('cancel-request shape', () => {
  it('뷰 읽기 — 모양이 깨지면 null', () => {
    expect(toCancelRequestView(view())).toEqual(view());
    expect(toCancelRequestView({ id: 'r1' })).toBeNull();
    expect(toCancelRequestView(null)).toBeNull();
  });

  it('37번 — 반영 줄에 상계를 적고, 거절 줄은 라벨로 보인다', () => {
    const applied = toCancelRequestView(
      view({ status: 'applied', outcome: { refundAmount: 20000, shippingCharge: 0, shippingRefund: 0, shippingNotAdjusted: false, externalRefundApplied: 10000 } }),
    )!;
    expect(cancelRequestLine(applied)).toBe('부분취소 반영 · 환불 20,000원 · 외부 환불 10,000원 상계');
    const rejected = toCancelRequestView(
      view({ status: 'rejected', rejection: { reasonCode: 'EXTERNAL_REFUND_UNRESOLVED', message: '외부 환불 10,000원', at: 't' } }),
    )!;
    expect(cancelRequestLine(rejected)).toBe('부분취소 실패 · 이미 환불한 금액 확인 필요 · 외부 환불 10,000원');
  });

  it('변경 기록 행 — 취소 요청 행만, 메타데이터에서 같은 뷰를 만든다', () => {
    const row = {
      id: 'r1',
      salesOrderId: 's1',
      origin: 'operator',
      status: 'rejected',
      deltas: [],
      occurredAt: '2026-10-07T00:00:00.000Z',
      reasonCode: 'CHANNEL_CANCEL_REQUEST',
      metadata: {
        request: { kind: 'cancel', scope: 'full', convertedFromFull: false },
        rejection: { reasonCode: 'NOT_CANCELABLE', message: '거절', at: '2026-10-07T00:01:00.000Z' },
      },
    };
    expect(cancelRequestFromAmendment(row)).toMatchObject({
      id: 'r1',
      status: 'rejected',
      scope: 'full',
      rejection: { reasonCode: 'NOT_CANCELABLE' },
    });
    expect(cancelRequestFromAmendment({ ...row, reasonCode: 'CHANNEL_ORDER_MODIFIED' })).toBeNull();
  });

  it.each([
    [{ channel: 'naver', orderStatus: 'confirmed', cancelRequest: null }, { kind: 'seller_center', label: '스마트스토어 판매자센터에서 취소' }],
    [{ channel: 'coupang', orderStatus: 'confirmed', cancelRequest: null }, { kind: 'seller_center', label: '쿠팡 판매자센터에서 취소' }],
    [
      { channel: 'medusa', orderStatus: 'confirmed', cancelRequest: view({ status: 'rejected', rejection: { reasonCode: 'NOT_CANCELABLE', message: '이미 출고', at: 'x' } }) },
      { kind: 'rejected', reason: '채널이 거절 · 이미 출고' },
    ],
    [{ channel: 'medusa', orderStatus: 'processing', cancelRequest: view({ status: 'applied' }) }, { kind: 'cancel', label: '강제취소' }],
    [{ channel: '3pl', orderStatus: 'confirmed', cancelRequest: null }, { kind: 'cancel', label: '취소' }],
  ])('행 → 취소 칸 %#', (row, expected) => {
    expect(cancelActionOf(row as never)).toEqual(expected);
  });

  it.each([
    [view({ status: 'applied', outcome: { refundAmount: 27500, shippingCharge: 3000, shippingRefund: 0, shippingNotAdjusted: false } }), '부분취소 반영 · 환불 27,500원 · 배송비 −3,000원'],
    [view({ status: 'applied', outcome: { refundAmount: 9000, shippingCharge: 0, shippingRefund: 3000, shippingNotAdjusted: false } }), '부분취소 반영 · 환불 9,000원 · 배송비 환불 3,000원'],
    [view({ status: 'applied', outcome: { refundAmount: 9000, shippingCharge: 0, shippingRefund: 0, shippingNotAdjusted: true } }), '부분취소 반영 · 환불 9,000원 · 배송비 미조정'],
    [view({ scope: 'full', status: 'applied' }), '전체취소 반영'],
    [view({ convertedFromFull: true }), '부분취소(출고분 제외) 확정 · 정산 중'],
    [view({ status: 'rejected', rejection: { reasonCode: 'OPERATOR_WITHDRAWN', message: 'm', at: 'x' } }), '부분취소 실패 · 요청 접음 · m'],
    [view({ status: 'superseded' }), '부분취소 요청 · 다른 변경으로 대체됨'],
  ])('변경 기록 한 줄 %#', (v, line) => {
    expect(cancelRequestLine(v as never)).toBe(line);
  });

  it('응답 가르기', () => {
    expect(isCancelRequested({ requestId: 'r1', status: 'settling', scope: 'full', convertedFromFull: false })).toBe(true);
    expect(isCancelRequested({ status: 'cancelled', refundStatus: 'succeeded' })).toBe(false);
  });
});

describe('정산(#1016 36번 재설계)', () => {
  const settlement = (over: Partial<SettlementView> = {}): SettlementView => ({
    requestId: 'r1',
    phase: 'refused',
    mode: 'auto',
    confirmedAt: '2026-10-12T01:00:00.000Z',
    deadlineAt: '2026-10-15T01:00:00.000Z',
    lastFailure: { code: 'wallet_refund_refused:REFUND_NOT_AUTOMATABLE', message: '자동 환불할 수 없는 결제수단입니다', retryable: false, at: '2026-10-12T01:00:05.000Z' },
    marketRequest: false,
    ...over,
  });

  it('응답의 settling·정산 칸을 읽는다 — 옛 core 응답(칸 없음)은 null', () => {
    const v = toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full', requestedAt: 'x', settlement: settlement(), refundMode: 'auto' });
    expect(v).toMatchObject({ status: 'settling', refundMode: 'auto', settlement: { phase: 'refused' } });
    expect(toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full' })).toMatchObject({ settlement: null, refundMode: null });
  });

  it('모양이 틀린 정산 칸은 null', () => {
    expect(toSettlementView({ requestId: 'r1', phase: 'weird' })).toBeNull();
    expect(toSettlementView(null)).toBeNull();
  });

  it.each([
    ['in_progress', '환불 처리 중', false],
    ['delayed', '환불 지연', true],
    ['refused', '환불 거절', true],
  ] as const)('취소 칸 — %s → %s', (phase, label, alert) => {
    const request = toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full', settlement: settlement({ phase }) });
    expect(cancelActionOf({ channel: 'medusa', orderStatus: 'cancelled', cancelRequest: request })).toEqual({ kind: 'settling', label, alert });
  });

  it('칩 이름 — 채널이 «이미 환불한 금액»을 물은 거절(external_refund_*)은 거절과 할 일이 달라 따로 부른다(스모크 발견 ③)', () => {
    const asked = settlement({ lastFailure: { code: 'external_refund_unresolved', message: 'x', retryable: false, at: 'x' } });
    expect(settlementLabel(asked)).toBe('이미 환불한 금액 확인 필요');
    expect(settlementLabel(settlement())).toBe('환불 거절');
    expect(settlementLabel(settlement({ phase: 'delayed' }))).toBe('환불 지연');
    // 다시 시도해 진행 중이면 지난 실패로 이름을 정하지 않는다
    expect(settlementLabel({ ...asked, phase: 'in_progress' })).toBe('환불 처리 중');
  });

  it('취소 칸 — 금액 확인 거절도 빨강(alert)이다', () => {
    const request = toCancelRequestView({
      id: 'r1',
      status: 'settling',
      scope: 'partial',
      settlement: settlement({ lastFailure: { code: 'external_refund_unresolved', message: 'x', retryable: false, at: 'x' } }),
    });
    expect(cancelActionOf({ channel: 'medusa', orderStatus: 'processing', cancelRequest: request })).toEqual({
      kind: 'settling',
      label: '이미 환불한 금액 확인 필요',
      alert: true,
    });
  });

  it('요청 줄 — 금액 확인 거절은 «부분취소 확정 · 이미 환불한 금액 확인 필요»', () => {
    const v = toCancelRequestView({
      id: 'r1',
      status: 'settling',
      scope: 'partial',
      settlement: settlement({ lastFailure: { code: 'external_refund_exceeds', message: 'x', retryable: false, at: 'x' } }),
    });
    expect(cancelRequestLine(v!)).toBe('부분취소 확정 · 이미 환불한 금액 확인 필요');
  });

  it('사유 — wallet·PG 거절은 «환불 거절», 그 밖은 «정산 실패 · 개발 확인»(PR 3 넘길 것 4)', () => {
    expect(settlementReason(settlement())).toBe('환불 거절 · 자동 환불할 수 없는 결제수단입니다');
    expect(settlementReason(settlement({ lastFailure: { code: 'not_found', message: 'Order not found', retryable: false, at: 'x' } }))).toBe(
      '정산 실패 · 개발 확인 · Order not found',
    );
    expect(settlementReason(settlement({ lastFailure: { code: 'http_502', message: '', retryable: true, at: 'x' } }))).toBe('정산 실패 · 개발 확인 · http_502');
    expect(settlementReason(settlement({ lastFailure: null }))).toBeNull();
    expect(settlementReason(settlement({ phase: 'in_progress' }))).toBeNull();
  });

  it('37번 — 채널이 «이미 환불한 금액»을 물은 정산(external_refund_*)이면 사유를 그 말로 보이고, 다시 시도에서 금액을 묻는다', () => {
    const asked = (code: string, over: Partial<SettlementView> = {}) =>
      settlement({ lastFailure: { code, message: '품목에 연결 안 된 외부 환불 3,000원이 있습니다', retryable: false, at: 'x' }, ...over });
    expect(settlementReason(asked('external_refund_unresolved'))).toBe('이미 환불한 금액 확인 필요 · 품목에 연결 안 된 외부 환불 3,000원이 있습니다');
    expect(asksAlreadyRefunded(asked('external_refund_unresolved'))).toBe(true);
    expect(asksAlreadyRefunded(asked('external_refund_exceeds'))).toBe(true);
    expect(asksAlreadyRefunded(asked('external_refund_unresolved', { phase: 'in_progress' }))).toBe(false);
    expect(asksAlreadyRefunded(settlement())).toBe(false);
    expect(asksAlreadyRefunded(null)).toBe(false);
  });

  it('37번 — 이미 환불한 금액 입력은 0 이상의 정수만(콤마 허용)', () => {
    expect(parseAlreadyRefunded('3000')).toBe(3000);
    expect(parseAlreadyRefunded(' 3,000 ')).toBe(3000);
    expect(parseAlreadyRefunded('0')).toBe(0);
    expect(parseAlreadyRefunded('')).toBeNull();
    expect(parseAlreadyRefunded('-1')).toBeNull();
    expect(parseAlreadyRefunded('12.5')).toBeNull();
    expect(parseAlreadyRefunded('abc')).toBeNull();
  });

  it('응답의 이번 시도 시작(startedAt)을 읽는다 — 옛 core 응답엔 없다', () => {
    expect(toSettlementView({ ...settlement(), startedAt: '2026-10-12T02:00:00.000Z' })).toMatchObject({ startedAt: '2026-10-12T02:00:00.000Z' });
    expect(toSettlementView(settlement())?.startedAt).toBeUndefined();
  });

  describe('정산 결과를 기다리는 동안만 다시 읽는다 — 결과(거절·완료·일시 실패)는 취소 응답 몇 초 뒤 따로 온다', () => {
    const START = Date.parse('2026-10-12T01:00:00.000Z');
    const detail = (over: Partial<SettlementView> = {}, status = 'settling') => ({
      cancelRequest: { id: 'r1', status, scope: 'full', settlement: settlement({ phase: 'in_progress', lastFailure: null, ...over }) },
    });

    it('막 확정한 정산(결과 없음, 2분 안)이 있으면 true', () => {
      expect(awaitsSettlementResult([null, detail()], START + 5_000)).toBe(true);
    });

    it('결과가 오면 false — 거절, 시작 뒤의 실패 사실, 정산 완료(settling 아님)', () => {
      const failedAfter = { code: 'http_500', message: '', retryable: true, at: '2026-10-12T01:00:04.000Z' };
      expect(awaitsSettlementResult([detail({ phase: 'refused', lastFailure: { ...failedAfter, retryable: false } })], START + 5_000)).toBe(false);
      expect(awaitsSettlementResult([detail({ lastFailure: failedAfter })], START + 5_000)).toBe(false);
      expect(awaitsSettlementResult([detail({}, 'applied')], START + 5_000)).toBe(false);
    });

    it('2분이 지나면 false — 막힌 정산을 계속 읽지 않는다(그건 리컨실러·보드의 몫)', () => {
      expect(awaitsSettlementResult([detail()], START + 120_001)).toBe(false);
    });

    it('[다시 시도]·[계좌 송금] 뒤엔 startedAt 이 기준 — 확정이 오래전이어도, 지난 시도의 실패는 «결과»가 아니다', () => {
      const restarted = Date.parse('2026-10-12T02:00:00.000Z');
      const old = { code: 'wallet_refund_refused:X', message: '거절', retryable: false, at: '2026-10-12T01:00:05.000Z' };
      expect(awaitsSettlementResult([detail({ phase: 'delayed', startedAt: '2026-10-12T02:00:00.000Z', lastFailure: old })], restarted + 3_000)).toBe(true);
    });

    it('옛 core(startedAt 없음)는 확정 시각을 기준으로 한다', () => {
      expect(awaitsSettlementResult([detail()], START + 3_000)).toBe(true);
    });
  });

  it('조치 — 정산 중엔 없음, 지연·거절엔 둘, 이미 계좌 송금이면 다시 시도만', () => {
    expect(settlementActionsOf(settlement({ phase: 'in_progress' }))).toEqual({ retry: false, manualRefund: false });
    expect(settlementActionsOf(settlement({ phase: 'delayed' }))).toEqual({ retry: true, manualRefund: true });
    expect(settlementActionsOf(settlement({ mode: 'manual' }))).toEqual({ retry: true, manualRefund: false });
    expect(settlementActionsOf(null)).toEqual({ retry: false, manualRefund: false });
  });

  describe('마켓 고객 취소요청 행(marketRequest) — 환불은 마켓이 하고 core 는 승인만 보낸다', () => {
    const observe = { code: 'approval_observe_mode', message: '관찰 모드 — 판매자센터에서 취소를 승인하세요.', retryable: false, at: 'x' };
    const market = (over: Partial<SettlementView> = {}) => settlement({ marketRequest: true, lastFailure: observe, ...over });

    it('core 응답의 marketRequest 를 읽는다 — 옛 응답(칸 없음)은 false', () => {
      expect(toSettlementView({ ...settlement(), marketRequest: true })?.marketRequest).toBe(true);
      const { marketRequest: _omit, ...old } = settlement();
      expect(toSettlementView(old)?.marketRequest).toBe(false);
    });

    it('관찰 모드 거절은 «판매자센터 승인 필요» — «환불 거절»·«개발 확인»이 아니다', () => {
      expect(settlementLabel(market())).toBe('판매자센터 승인 필요');
      expect(settlementReason(market())).toBe('판매자센터 승인 필요 · 관찰 모드 — 판매자센터에서 취소를 승인하세요.');
      const v = toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full', settlement: market() });
      expect(cancelRequestLine(v!)).toBe('전체취소 확정 · 판매자센터 승인 필요');
    });

    it('승인 실행부의 다른 재시도 불가 실패(쿠팡 출고중지 실패·4xx 등)도 같은 말이다', () => {
      const stop = { code: 'coupang_stop_shipment_failed', message: '이미 출고됨', retryable: false, at: 'x' };
      expect(settlementLabel(market({ lastFailure: stop }))).toBe('판매자센터 승인 필요');
      expect(settlementReason(market({ lastFailure: { ...stop, code: 'http_400', message: '' } }))).toBe('판매자센터 승인 필요 · http_400');
    });

    it('조치 — [다시 시도]만, [계좌 송금으로 환불]은 없다(core 가 거절한다)', () => {
      expect(settlementActionsOf(market())).toEqual({ retry: true, manualRefund: false });
      expect(settlementActionsOf(market({ phase: 'delayed', lastFailure: null }))).toEqual({ retry: true, manualRefund: false });
      expect(settlementActionsOf(market({ phase: 'in_progress' }))).toEqual({ retry: false, manualRefund: false });
    });

    it('거절이 아니면 기존 이름 그대로 — 진행 중·지연', () => {
      expect(settlementLabel(market({ phase: 'in_progress' }))).toBe('환불 처리 중');
      expect(settlementReason(market({ phase: 'in_progress' }))).toBeNull();
      expect(settlementLabel(market({ phase: 'delayed' }))).toBe('환불 지연');
    });

    it('Medusa 행은 그대로 — 같은 실패 코드여도 «환불 거절»·계좌 송금 있음', () => {
      expect(settlementLabel(settlement({ lastFailure: observe }))).toBe('환불 거절');
      expect(settlementActionsOf(settlement())).toEqual({ retry: true, manualRefund: true });
    });
  });

  it('경과·기한 — 기한은 한국 날짜', () => {
    // 확정 01:00Z, 지금 02:30Z → 1시간 30분. 기한 2026-10-15T01:00Z = 10/15(목) KST
    expect(settlementTiming(settlement(), Date.parse('2026-10-12T02:30:00.000Z'))).toBe('확정 후 1시간 30분 · 기한 10/15(목)');
  });

  it('줄 문구 — 확정 + 정산 상태', () => {
    const v = toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full', settlement: settlement({ phase: 'delayed' }) })!;
    expect(cancelRequestLine(v)).toBe('전체취소 확정 · 환불 지연');
  });

  it('운영자 취소 응답은 늘 확정 — 상태와 무관하게 «취소했습니다»(PR 6)', () => {
    expect(cancelRequestToast({ requestId: 'r', status: 'settling', scope: 'full', convertedFromFull: false })).toBe('취소했습니다. 환불은 채널이 처리합니다.');
    expect(cancelRequestToast({ requestId: 'r', status: 'applied', scope: 'partial', convertedFromFull: true })).toBe(
      '출고된 상품을 뺀 나머지를 취소했습니다. 환불은 채널이 처리합니다.',
    );
  });

  it('옛 requested 응답은 뷰가 되지 않는다 — 버튼 없이 «취소»로 다시 요청할 수 있다', () => {
    expect(toCancelRequestView({ id: 'r', status: 'requested', scope: 'full' })).toBeNull();
    expect(cancelActionOf({ channel: 'medusa', orderStatus: 'confirmed', cancelRequest: null })).toEqual({ kind: 'cancel', label: '취소' });
  });

  it('계좌 송금 확인 문구는 실제 화면 이름을 쓴다(D7, PR 6 — 환불 내역에 [완료 처리]가 생겼다)', () => {
    expect(MANUAL_REFUND_CONFIRM_TEXT).toBe('고객에게 계좌를 받아 직접 송금한 뒤, 결제 관리 › 환불 내역에서 [완료 처리]를 눌러 주세요.');
  });
});

describe('계좌 송금으로 바꾼 정산 — 남은 할 일', () => {
  const manual = (over: Partial<SettlementView> = {}): SettlementView => ({
    requestId: 'r1',
    phase: 'delayed',
    mode: 'manual',
    confirmedAt: '2026-10-12T01:00:00.000Z',
    startedAt: '2026-10-12T02:00:00.000Z',
    deadlineAt: '2026-10-15T01:00:00.000Z',
    lastFailure: null,
    marketRequest: false,
    ...over,
  });

  it('바꾼 직후에도 단계는 확정 시각 기준 «지연»이지만, 이름은 지금 기다리는 일이고 경고색이 아니다', () => {
    expect(settlementLabel(manual())).toBe('계좌 송금 준비');
    expect(settlementLabel(manual({ phase: 'in_progress' }))).toBe('계좌 송금 준비');
    expect(settlementAlert(manual())).toBe(false);
    const request = toCancelRequestView({ id: 'r1', status: 'settling', scope: 'full', settlement: manual() });
    expect(cancelActionOf({ channel: 'medusa', orderStatus: 'cancelled', cancelRequest: request })).toEqual({
      kind: 'settling',
      label: '계좌 송금 준비',
      alert: false,
    });
  });

  it('남은 할 일은 송금과 [완료 처리] — 좁은 칸엔 짧게', () => {
    expect(manualRefundTodo(manual())).toBe(
      '취소가 반영되면 환불 내역에 송금 대기 환불이 생깁니다. 고객 계좌로 송금한 뒤 [완료 처리]를 눌러 주세요.',
    );
    expect(manualRefundTodo(manual(), 'short')).toBe('취소가 반영되면 송금하고 환불 내역에서 [완료 처리]');
  });

  it('거절되면 거절 이름·경고 그대로, 할 일 문구는 없다', () => {
    const refused = manual({
      phase: 'refused',
      lastFailure: { code: 'wallet_refund_refused:X', message: '거절', retryable: false, at: '2026-10-12T02:00:05.000Z' },
    });
    expect(settlementLabel(refused)).toBe('환불 거절');
    expect(settlementAlert(refused)).toBe(true);
    expect(manualRefundTodo(refused)).toBeNull();
  });

  it('자동 정산은 그대로 — 지연은 경고, 할 일 문구 없음', () => {
    const auto = manual({ mode: 'auto' });
    expect(settlementLabel(auto)).toBe('환불 지연');
    expect(settlementAlert(auto)).toBe(true);
    expect(settlementAlert(manual({ mode: 'auto', phase: 'in_progress' }))).toBe(false);
    expect(manualRefundTodo(auto)).toBeNull();
    expect(manualRefundTodo(null)).toBeNull();
  });
});

describe('취소 요청이 걸린 주문 줄', () => {
  const requestWith = (lines: unknown) =>
    toCancelRequestView({ id: 'r1', status: 'settling', scope: 'partial', lines });

  it('요청한 줄에만 걸리고, 수량을 싣고, 정산 버튼은 첫 요청 줄에 둔다', () => {
    const request = requestWith([
      { salesOrderLineId: 'l2', quantity: 1 },
      { salesOrderLineId: 'l3', quantity: 2 },
    ]);
    expect(cancelRequestOnLine(request, 'l1', true)).toBeNull();
    expect(cancelRequestOnLine(request, 'l2', false)).toEqual({ quantity: 1, first: true });
    expect(cancelRequestOnLine(request, 'l3', false)).toEqual({ quantity: 2, first: false });
  });

  it('줄을 모르는 옛 응답은 모든 줄에 걸고 정산 버튼은 주문 첫 줄에 둔다', () => {
    const request = requestWith(undefined);
    expect(request?.lines).toEqual([]);
    expect(cancelRequestOnLine(request, 'l1', true)).toEqual({ quantity: null, first: true });
    expect(cancelRequestOnLine(request, 'l2', false)).toEqual({ quantity: null, first: false });
  });

  it('모양이 어긋난 줄은 버린다', () => {
    expect(requestWith([{ salesOrderLineId: 'l1', quantity: 0 }, { quantity: 1 }])?.lines).toEqual([]);
  });

  it('요청이 없으면 걸리지 않는다', () => {
    expect(cancelRequestOnLine(null, 'l1', true)).toBeNull();
  });
});

describe('기다리는 취소 문구', () => {
  it('상품명과 수량을 잇고, 이름을 모르면 «상품»', () => {
    expect(
      pendingCancellationItems({
        operationId: 'op',
        lines: [
          { shipmentLineId: 'a', salesOrderLineId: null, skuName: '상품 A', qty: 1 },
          { shipmentLineId: 'b', salesOrderLineId: null, skuName: '', qty: 2 },
        ],
      })
    ).toBe('상품 A 1개, 상품 2개');
  });
});
