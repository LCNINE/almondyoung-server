import { CmsSettlementPollerService } from './cms-settlement-poller.service';

// W2: 정산 폴러가 이미 종료(취소/실패)된 intent를 정산성공으로 되살리지 않는지 검증.

function makePoller(intentStatus: string, invoiceId: string | null = null) {
  const mockTx = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
  };
  const db = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    transaction: jest.fn().mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mockTx)),
  };
  const dbService = { db };
  const cmsApi = {};
  const chargesService = { updateStatus: jest.fn().mockResolvedValue(undefined) };
  const stateTransitionService = { transitionIntent: jest.fn().mockResolvedValue(undefined) };
  const autoCaptureService = { attemptAutoCapture: jest.fn().mockResolvedValue(undefined) };
  const paymentIntentsService = {
    findById: jest.fn().mockResolvedValue({
      id: 'intent-1',
      status: intentStatus,
      userId: 'user-1',
      payableAmount: 29900,
      currency: 'KRW',
      invoiceId,
      metadata: {},
    }),
  };
  const invoiceOutcomeService = {
    markPaid: jest.fn().mockResolvedValue(undefined),
    registerAttemptFailure: jest.fn().mockResolvedValue(undefined),
  };
  const hyosungCashReceipts = { issueForWithdrawal: jest.fn().mockResolvedValue(undefined) };
  const poller = new CmsSettlementPollerService(
    dbService as never,
    cmsApi as never,
    chargesService as never,
    stateTransitionService as never,
    autoCaptureService as never,
    paymentIntentsService as never,
    invoiceOutcomeService as never,
    hyosungCashReceipts as never,
  );
  return {
    poller,
    db,
    mockTx,
    chargesService,
    stateTransitionService,
    autoCaptureService,
    invoiceOutcomeService,
    hyosungCashReceipts,
  };
}

const withdrawal = {
  id: 'wd-1',
  transactionId: 'txn-1',
  chargeId: 'charge-1',
  intentId: 'intent-1',
  status: 'REQUESTED',
} as never;
const apiData = { status: '출금성공', result: { code: '0000', message: 'ok' }, actualAmount: 29900, fee: 0 } as never;

describe('CmsSettlementPollerService.handleWithdrawalSuccess (W2 reconcile guard)', () => {
  it('does NOT resurrect a CANCELED intent — only records the withdrawal, no charge/intent transition', async () => {
    const { poller, db, chargesService, stateTransitionService, autoCaptureService } = makePoller('CANCELED');

    await (poller as never as { handleWithdrawalSuccess: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalSuccess(withdrawal, apiData);

    // withdrawal 실태만 SUCCEEDED로 기록(단건 update), charge/intent는 건드리지 않음
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(chargesService.updateStatus).not.toHaveBeenCalled();
    expect(stateTransitionService.transitionIntent).not.toHaveBeenCalled();
    expect(autoCaptureService.attemptAutoCapture).not.toHaveBeenCalled();
  });

  it('completes normally (charge SUCCEEDED + intent AUTHORIZED in one tx) for a PENDING_SETTLEMENT intent', async () => {
    const { poller, db, chargesService, stateTransitionService, autoCaptureService } = makePoller('PENDING_SETTLEMENT');

    await (poller as never as { handleWithdrawalSuccess: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalSuccess(withdrawal, apiData);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(chargesService.updateStatus).toHaveBeenCalledWith('charge-1', 'SUCCEEDED', expect.anything(), expect.anything());
    expect(stateTransitionService.transitionIntent).toHaveBeenCalledWith(
      'intent-1',
      'AUTHORIZED',
      expect.anything(),
      'PENDING_SETTLEMENT',
      expect.anything(),
    );
    expect(autoCaptureService.attemptAutoCapture).toHaveBeenCalled();
  });

  it('인보이스 연결 intent 정산 성공 → invoice markPaid 훅 호출', async () => {
    const { poller, invoiceOutcomeService } = makePoller('PENDING_SETTLEMENT', 'inv-1');

    await (poller as never as { handleWithdrawalSuccess: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalSuccess(withdrawal, apiData);

    expect(invoiceOutcomeService.markPaid).toHaveBeenCalledWith('inv-1', 'intent-1');
  });

  it('인보이스 미연결 intent(레거시 경로)는 invoice 훅을 타지 않음', async () => {
    const { poller, invoiceOutcomeService } = makePoller('PENDING_SETTLEMENT');

    await (poller as never as { handleWithdrawalSuccess: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalSuccess(withdrawal, apiData);

    expect(invoiceOutcomeService.markPaid).not.toHaveBeenCalled();
  });
});

describe('CmsSettlementPollerService.handleWithdrawalSuccess 효성 현금영수증 발급', () => {
  const callSuccess = (poller: CmsSettlementPollerService) =>
    (poller as never as { handleWithdrawalSuccess: (w: unknown, a: unknown) => Promise<void> }).handleWithdrawalSuccess(
      withdrawal,
      apiData,
    );

  it('success path calls issueForWithdrawal after commit', async () => {
    const { poller, db, hyosungCashReceipts, autoCaptureService } = makePoller('PENDING_SETTLEMENT');
    const order: string[] = [];
    db.transaction.mockImplementation(async () => {
      order.push('commit');
    });
    hyosungCashReceipts.issueForWithdrawal.mockImplementation(async () => {
      order.push('issue');
    });
    autoCaptureService.attemptAutoCapture.mockImplementation(async () => {
      order.push('capture');
    });

    await callSuccess(poller);

    expect(hyosungCashReceipts.issueForWithdrawal).toHaveBeenCalledWith('wd-1');
    expect(order).toEqual(['commit', 'issue', 'capture']);
  });

  it('issue failure does not stop auto-capture', async () => {
    const { poller, hyosungCashReceipts, autoCaptureService, invoiceOutcomeService } = makePoller(
      'PENDING_SETTLEMENT',
      'inv-1',
    );
    hyosungCashReceipts.issueForWithdrawal.mockRejectedValue(new Error('hyosung down'));

    await expect(callSuccess(poller)).resolves.toBeUndefined();

    expect(autoCaptureService.attemptAutoCapture).toHaveBeenCalled();
    expect(invoiceOutcomeService.markPaid).toHaveBeenCalledWith('inv-1', 'intent-1');
  });

  it('canceled intent branch never issues', async () => {
    for (const status of ['CANCELED', 'FAILED']) {
      const { poller, hyosungCashReceipts } = makePoller(status);

      await callSuccess(poller);

      expect(hyosungCashReceipts.issueForWithdrawal).not.toHaveBeenCalled();
    }
  });

  it('a failed settlement transaction never issues', async () => {
    const { poller, db, hyosungCashReceipts } = makePoller('PENDING_SETTLEMENT');
    db.transaction.mockRejectedValue(new Error('illegal transition'));

    await expect(callSuccess(poller)).rejects.toThrow('illegal transition');

    expect(hyosungCashReceipts.issueForWithdrawal).not.toHaveBeenCalled();
  });
});

// 실패 경로도 성공 경로와 대칭: withdrawal·charge·intent 를 한 tx 로 묶어 부분커밋 고아를 막고,
// 이미 종료된 intent 는 재전이하지 않는다.
const failApiData = { status: '출금실패', result: { code: '9999', message: '잔액부족' } } as never;

describe('CmsSettlementPollerService.handleWithdrawalFailure (single-tx + terminal guard)', () => {
  it('PENDING_SETTLEMENT intent → charge FAILED + intent FAILED 를 한 tx 로 처리', async () => {
    const { poller, db, chargesService, stateTransitionService } = makePoller('PENDING_SETTLEMENT');

    await (poller as never as { handleWithdrawalFailure: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalFailure(withdrawal, failApiData);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(chargesService.updateStatus).toHaveBeenCalledWith('charge-1', 'FAILED', expect.anything(), expect.anything());
    expect(stateTransitionService.transitionIntent).toHaveBeenCalledWith(
      'intent-1',
      'FAILED',
      expect.anything(),
      'PENDING_SETTLEMENT',
      expect.anything(),
    );
  });

  it('이미 CANCELED 인 intent → withdrawal 만 FAILED 기록, charge/intent 전이 없음(불법전이 방지)', async () => {
    const { poller, db, chargesService, stateTransitionService } = makePoller('CANCELED');

    await (poller as never as { handleWithdrawalFailure: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalFailure(withdrawal, failApiData);

    expect(db.update).toHaveBeenCalledTimes(1); // withdrawal 단건 update
    expect(db.transaction).not.toHaveBeenCalled();
    expect(chargesService.updateStatus).not.toHaveBeenCalled();
    expect(stateTransitionService.transitionIntent).not.toHaveBeenCalled();
  });

  it('인보이스 연결 intent 정산 실패 → invoice 실패 집계 훅 호출', async () => {
    const { poller, invoiceOutcomeService } = makePoller('PENDING_SETTLEMENT', 'inv-1');

    await (poller as never as { handleWithdrawalFailure: (w: unknown, a: unknown) => Promise<void> })
      .handleWithdrawalFailure(withdrawal, failApiData);

    expect(invoiceOutcomeService.registerAttemptFailure).toHaveBeenCalledWith('inv-1', 'intent-1', '9999', '잔액부족');
  });
});

// 출금일 «당일»부터 조회하도록 바꾸면서, 당일의 404 를 「접수 유실」로 확정하면
// 아직 반영 안 된 정상 출금을 죽인다. 그 경계를 못 박는다.
import { kstTodayYyyymmdd, kstYesterdayYyyymmdd } from './cms-date.util';

function makePollerFor404(statusCode: number) {
  const base = makePoller('PENDING_SETTLEMENT');
  const cmsApi = {
    getWithdrawal: jest.fn().mockResolvedValue({ ok: false, statusCode, error: { code: 'E', message: 'not found' } }),
  };
  const poller = new CmsSettlementPollerService(
    { db: base.db } as never,
    cmsApi as never,
    base.chargesService as never,
    base.stateTransitionService as never,
    base.autoCaptureService as never,
    { findById: jest.fn().mockResolvedValue({ id: 'intent-1', status: 'PENDING_SETTLEMENT', metadata: {} }) } as never,
    base.invoiceOutcomeService as never,
    base.hyosungCashReceipts as never,
  );
  return { poller, chargesService: base.chargesService, stateTransitionService: base.stateTransitionService };
}

describe('CMS 출금 404 판정의 날짜 경계', () => {
  it('출금일 당일의 404 는 실패로 확정하지 않는다 — 다음 주기에 재조회한다', async () => {
    const { poller, chargesService, stateTransitionService } = makePollerFor404(404);
    await (poller as unknown as { processWithdrawal: (w: unknown) => Promise<void> }).processWithdrawal({
      ...(withdrawal as object),
      paymentDate: kstTodayYyyymmdd(),
    });

    expect(chargesService.updateStatus).not.toHaveBeenCalled();
    expect(stateTransitionService.transitionIntent).not.toHaveBeenCalled();
  });

  it('출금일이 지난 뒤의 404 는 접수 유실로 확정한다', async () => {
    const { poller, chargesService } = makePollerFor404(404);
    await (poller as unknown as { processWithdrawal: (w: unknown) => Promise<void> }).processWithdrawal({
      ...(withdrawal as object),
      paymentDate: kstYesterdayYyyymmdd(),
    });

    expect(chargesService.updateStatus).toHaveBeenCalled();
  });
});

// 당일 조회의 목적은 «성공을 하루 빨리 확정»하는 것이다. 당일의 실패가 최종인지는 확인된 적이 없으므로
// 실패는 예전처럼 D+1 이후에만 확정한다.
function makePollerWithResult(payment: unknown) {
  const base = makePoller('PENDING_SETTLEMENT');
  const cmsApi = { getWithdrawal: jest.fn().mockResolvedValue({ ok: true, data: { payment } }) };
  const poller = new CmsSettlementPollerService(
    { db: base.db } as never,
    cmsApi as never,
    base.chargesService as never,
    base.stateTransitionService as never,
    base.autoCaptureService as never,
    { findById: jest.fn().mockResolvedValue({ id: 'intent-1', status: 'PENDING_SETTLEMENT', metadata: {} }) } as never,
    base.invoiceOutcomeService as never,
    base.hyosungCashReceipts as never,
  );
  const process = (paymentDate: string) =>
    (poller as unknown as { processWithdrawal: (w: unknown) => Promise<void> }).processWithdrawal({
      ...(withdrawal as object),
      paymentDate,
    });
  return { process, chargesService: base.chargesService };
}

describe('CMS 출금 결과의 날짜 경계', () => {
  it('출금일 당일의 출금실패는 확정하지 않는다', async () => {
    const { process, chargesService } = makePollerWithResult(failApiData);
    await process(kstTodayYyyymmdd());
    expect(chargesService.updateStatus).not.toHaveBeenCalled();
  });

  it('출금일이 지난 뒤의 출금실패는 확정한다', async () => {
    const { process, chargesService } = makePollerWithResult(failApiData);
    await process(kstYesterdayYyyymmdd());
    expect(chargesService.updateStatus).toHaveBeenCalled();
  });

  it('출금일 당일의 출금성공은 바로 확정한다', async () => {
    const { process, chargesService } = makePollerWithResult(apiData);
    await process(kstTodayYyyymmdd());
    expect(chargesService.updateStatus).toHaveBeenCalled();
  });
});
