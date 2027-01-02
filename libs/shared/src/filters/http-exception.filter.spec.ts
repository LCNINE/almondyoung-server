import { ArgumentsHost, ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { GlobalExceptionFilter } from './http-exception.filter';
import { ConflictError, NotFoundError, TooManyRequestsError } from './domain-exceptions';

describe('domain error response contract', () => {
  it.each([
    'OPERATION_PAYLOAD_MISMATCH',
    'OPERATION_IN_PROGRESS',
    'CLIENT_UPDATE_REQUIRED',
    'SHIPMENT_ALREADY_DISPATCHED',
    'CS_INTAKE_ACTOR_MISMATCH',
    'CS_INTAKE_BODY_MISMATCH',
    'CS_INTAKE_ORDER_MISMATCH',
  ])('preserves %s in both code and error', (code) => {
    let response: unknown;
    const reply = {
      status: () => reply,
      send: (body: unknown) => {
        response = body;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/inventory' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(new ConflictException({ code, message: '작업을 확인해 주세요.' }), host);
    expect(response).toMatchObject({ error: code, code, message: '작업을 확인해 주세요.' });
  });
});

it('keeps request query values out of exception diagnostics', () => {
  let response: unknown;
  const reply = {
    status: () => reply,
    send: (body: unknown) => {
      response = body;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => reply,
      getRequest: () => ({ method: 'GET', url: '/sales-orders?keyword=synthetic-secret' }),
    }),
  } as ArgumentsHost;

  new GlobalExceptionFilter().catch(new ForbiddenException('blocked'), host);

  expect(JSON.stringify(response)).not.toContain('synthetic-secret');
});

// 응답 필터를 거친 본문만 돌려주는 가짜 reply/host. details 허용목록 describe 들이 공유한다
function render(code: string, details: unknown) {
  let body: unknown;
  const reply = {
    status: () => reply,
    send: (value: unknown) => {
      body = value;
    },
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
  } as ArgumentsHost;
  new GlobalExceptionFilter().catch(new ConflictException({ code, message: 'blocked', details }), host);
  return body;
}

describe('preparation details allowlist', () => {
  it('preserves known preparation action details without arbitrary fields', () => {
    expect(
      render('SIMPLE_OUTBOUND_PLAN_INVALIDATED', {
        reasonCode: 'SOURCE_INSUFFICIENT',
        recovery: 'retry_preparation',
        secret: 'hidden',
      }),
    ).toMatchObject({ details: { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'retry_preparation' } });
    expect(
      JSON.stringify(
        render('SIMPLE_OUTBOUND_PLAN_INVALIDATED', {
          reasonCode: 'SOURCE_INSUFFICIENT',
          recovery: 'retry_preparation',
          secret: 'hidden',
        }),
      ),
    ).not.toContain('hidden');
  });
  it('keeps BATCH_NOT_STARTED so the app can show the start-from-batch-screen message', () => {
    expect(
      render('SIMPLE_OUTBOUND_PLAN_INVALIDATED', { reasonCode: 'BATCH_NOT_STARTED', recovery: 'retry_preparation' }),
    ).toMatchObject({ details: { reasonCode: 'BATCH_NOT_STARTED', recovery: 'retry_preparation' } });
  });
  it.each([
    ['OTHER', { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'retry_preparation' }],
    ['SIMPLE_OUTBOUND_PLAN_INVALIDATED', { reasonCode: 'DB_ERROR', recovery: 'retry_preparation' }],
    ['SIMPLE_OUTBOUND_PLAN_INVALIDATED', { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'unknown' }],
  ])('drops unrecognized %s details', (code, details) => {
    expect(render(String(code), details)).not.toHaveProperty('details');
  });
});

describe('line box details allowlist (#1063)', () => {
  const box = { shipmentId: 's-1', status: 'planned', batchId: 'b-1', hasActiveWaybill: false };

  it('passes the blocking boxes so the screen can link to the batch', () => {
    expect(render('LINE_BOX_NOT_DRAFT', { fulfillmentOrderId: 'fo-1', boxes: [box] })).toMatchObject({
      code: 'LINE_BOX_NOT_DRAFT',
      details: { fulfillmentOrderId: 'fo-1', boxes: [box] },
    });
  });

  it('accepts a null fulfillmentOrderId and drops fields outside the shape', () => {
    const body = render('LINE_BOX_NOT_DRAFT', {
      fulfillmentOrderId: null,
      secret: 'hidden',
      boxes: [{ ...box, batchId: null, secret: 'hidden' }],
    });
    expect(body).toMatchObject({ details: { fulfillmentOrderId: null, boxes: [{ ...box, batchId: null }] } });
    expect(JSON.stringify(body)).not.toContain('hidden');
  });

  it.each([
    ['OTHER', { fulfillmentOrderId: 'fo-1', boxes: [box] }],
    ['LINE_BOX_NOT_DRAFT', { fulfillmentOrderId: 'fo-1' }],
    ['LINE_BOX_NOT_DRAFT', { fulfillmentOrderId: 7, boxes: [box] }],
    ['LINE_BOX_NOT_DRAFT', { fulfillmentOrderId: 'fo-1', boxes: [{ ...box, hasActiveWaybill: 'no' }] }],
    ['LINE_BOX_NOT_DRAFT', { fulfillmentOrderId: 'fo-1', boxes: [null] }],
  ])('drops malformed %s details', (code, details) => {
    expect(render(String(code), details)).not.toHaveProperty('details');
  });
});

describe('recent same stock change details', () => {
  class RecentSame extends ConflictError {
    getErrorCode() {
      return 'RECENT_SAME_STOCK_CHANGE';
    }
  }

  const hit = { eventId: 'e-1', skuId: 's-1', quantity: 3, occurredAt: '2026-12-23T02:57:00.000Z' };
  const bodyOf = (rows: unknown) => {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/inbound' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(
      new RecentSame('같은 입고', { recentSameStockChanges: rows as (typeof hit)[] }),
      host,
    );

    return body;
  };

  it('정해진 칸만 내보낸다', () => {
    expect(bodyOf([{ ...hit, secret: 'hidden' }])).toMatchObject({
      code: 'RECENT_SAME_STOCK_CHANGE',
      details: { recentSameStockChanges: [hit] },
    });
    expect(JSON.stringify(bodyOf([{ ...hit, secret: 'hidden' }]))).not.toContain('"secret"');
  });

  it.each([['e-1'], [[{ ...hit, quantity: '3' }]], [[null]]])('모양이 다르면 버린다', (rows) => {
    expect(bodyOf(rows)).not.toHaveProperty('details');
  });
});

describe('required permissions on a permission denial', () => {
  function render(exception: unknown) {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'GET', url: '/' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(exception, host);
    return body;
  }

  it('keeps the permission keys a 403 names so the screen can say which one is missing', () => {
    expect(
      render(new ForbiddenException({ message: 'Permission required', requiredPermissions: ['order.order.write'] })),
    ).toMatchObject({ requiredPermissions: ['order.order.write'] });
  });

  it('drops anything that is not a list of strings, and never adds it to other statuses', () => {
    expect(
      render(new ForbiddenException({ message: 'x', requiredPermissions: 'order.order.write' })),
    ).not.toHaveProperty('requiredPermissions');
    expect(render(new ForbiddenException({ message: 'x', requiredPermissions: [1] }))).not.toHaveProperty(
      'requiredPermissions',
    );
    expect(render(new ConflictException({ message: 'x', requiredPermissions: ['a.b.c'] }))).not.toHaveProperty(
      'requiredPermissions',
    );
  });
});

describe('scanned product name on a not-in-shipment rejection', () => {
  function render(exception: unknown) {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(exception, host);
    return body;
  }

  it('keeps the name so the station can say which product was picked by mistake', () => {
    const code = 'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT';
    expect(render(new ConflictException({ code, message: 'x', scannedSkuName: '컬러크림 6N' }))).toMatchObject({
      code,
      scannedSkuName: '컬러크림 6N',
    });
  });

  it('drops it for other codes and for anything that is not a string', () => {
    expect(
      render(new ConflictException({ code: 'SIMPLE_OUTBOUND_OVERSCAN', message: 'x', scannedSkuName: '컬러크림 6N' })),
    ).not.toHaveProperty('scannedSkuName');
    expect(
      render(new ConflictException({ code: 'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT', message: 'x', scannedSkuName: 1 })),
    ).not.toHaveProperty('scannedSkuName');
  });
});

describe('database deadlock victims', () => {
  // 교착 피해자는 다시 시도하면 되는 요청이다 — 어느 자리에서 끊길지는 Postgres 가 고르므로 필터가 한 곳에서 409 로 답한다
  function renderWithStatus(exception: unknown) {
    let body: unknown;
    let status = 0;
    const reply = {
      status: (value: number) => {
        status = value;
        return reply;
      },
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(exception, host);
    return { status, body };
  }

  const driverError = (code: string, message: string) => Object.assign(new Error(message), { code });

  let warn: jest.SpyInstance;
  let consoleError: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('answers a thrown 40P01 with 409 DEADLOCK_RETRY and logs one warning with the driver message', () => {
    const { status, body } = renderWithStatus(driverError('40P01', 'deadlock detected'));

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: 'DEADLOCK_RETRY',
      error: 'DEADLOCK_RETRY',
      message: '잠시 뒤 다시 시도해 주세요',
    });
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringContaining('deadlock detected')]);
    expect(consoleError.mock.calls).toEqual([]);
  });

  it('answers a 40P01 that the query builder wrapped as cause the same way', () => {
    const wrapped = new Error('Failed query: SELECT pg_advisory_xact_lock(hashtext($1))', {
      cause: driverError('40P01', 'deadlock detected'),
    });

    expect(renderWithStatus(wrapped)).toMatchObject({ status: 409, body: { code: 'DEADLOCK_RETRY' } });
  });

  it('answers a 40P01 wrapped twice (service wrapping the query builder error) with 409', () => {
    const wrapped = new Error('service failed', {
      cause: new Error('Failed query', { cause: driverError('40P01', 'deadlock detected') }),
    });

    expect(renderWithStatus(wrapped)).toMatchObject({ status: 409, body: { code: 'DEADLOCK_RETRY' } });
  });

  it('stops following a cyclic cause chain and answers 500', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as Error & { cause?: unknown }).cause = b;

    expect(renderWithStatus(a)).toMatchObject({ status: 500 });
  });

  it('still answers other driver errors with 500', () => {
    expect(renderWithStatus(driverError('23505', 'duplicate key'))).toMatchObject({
      status: 500,
      body: { code: 'INTERNAL_SERVER_ERROR' },
    });
    expect(
      renderWithStatus(new Error('Failed query', { cause: driverError('40001', 'could not serialize') })),
    ).toMatchObject({ status: 500 });
  });
});

describe('domain exception details', () => {
  function renderDomain(exception: Error) {
    let body: unknown;
    let status: number | undefined;
    const reply = {
      status: (value: number) => {
        status = value;
        return reply;
      },
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(exception, host);
    return { status, body };
  }

  it('횟수 제한 예외는 429 로 나간다', () => {
    const rendered = renderDomain(new TooManyRequestsError('잠시 뒤 다시 시도해 주세요'));

    expect(rendered.status).toBe(429);
    expect(rendered.body).toMatchObject({ code: 'TOO_MANY_REQUESTS', message: '잠시 뒤 다시 시도해 주세요' });
  });

  it('수기 주문 충돌의 허용 칸만 details 로 응답한다', () => {
    const details = {
      manualOrderConflict: {
        orderNo: 'TEST-1',
        vendorName: '판매처',
        round: 2,
        createdByName: '김담당',
        createdAt: '2026-12-02T05:30:00.000Z',
        createdBy: 'internal-worker-id',
      },
      extra: { privateValue: 'do-not-return' },
    };

    expect(renderDomain(new ConflictError('이미 있습니다', details)).body).toMatchObject({
      code: 'CONFLICT',
      message: '이미 있습니다',
      details: {
        manualOrderConflict: {
          orderNo: 'TEST-1',
          vendorName: '판매처',
          round: 2,
          createdByName: '김담당',
          createdAt: '2026-12-02T05:30:00.000Z',
        },
      },
    });
    expect(JSON.stringify(renderDomain(new ConflictError('이미 있습니다', details)).body)).not.toContain(
      'internal-worker-id',
    );
    expect(JSON.stringify(renderDomain(new ConflictError('이미 있습니다', details)).body)).not.toContain(
      'do-not-return',
    );
  });

  it('허용하지 않은 details 형상과 이메일 이름은 노출하지 않는다', () => {
    expect(
      renderDomain(new ConflictError('이미 있습니다', { existing: { round: 2 } } as never)).body,
    ).not.toHaveProperty('details');
    const response = renderDomain(
      new ConflictError('이미 있습니다', {
        manualOrderConflict: {
          orderNo: 'TEST-1',
          vendorName: null,
          round: null,
          createdByName: 'worker@example.invalid',
          createdAt: '2026-12-02T05:30:00.000Z',
        },
      }),
    );

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      details: { manualOrderConflict: { createdByName: null } },
    });
  });

  it('details 가 없으면 응답에 details 를 만들지 않는다', () => {
    expect(renderDomain(new NotFoundError('없습니다')).body).not.toHaveProperty('details');
  });
});

describe('멱등 키는 오류 응답에 싣지 않는다', () => {
  it('명령이 제공한 현장 문구는 내보내고 키는 숨긴다', () => {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
    } as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new ConflictException({
        code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
        message: '앞서 보낸 요청과 내용이 다릅니다.',
        idempotencyKey: 'key-must-not-leak',
      }),
      host,
    );

    expect(body).toMatchObject({
      code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
      message: '앞서 보낸 요청과 내용이 다릅니다.',
    });
    expect(JSON.stringify(body)).not.toContain('key-must-not-leak');
  });

  it.each(['FULFILLMENT_IDEMPOTENCY_MISMATCH', 'FULFILLMENT_COMMAND_IN_PROGRESS'])('%s', (code) => {
    let body: unknown;
    const reply = {
      status: () => reply,
      send: (value: unknown) => {
        body = value;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => reply, getRequest: () => ({ method: 'POST', url: '/' }) }),
    } as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new ConflictException({
        code,
        commandType: 'shipment.waybill.issue',
        idempotencyKey: 'key-must-not-leak',
        operationId: null,
      }),
      host,
    );

    expect(body).toMatchObject({ code, error: code });
    expect(body).toHaveProperty('message', '서버 오류가 발생했습니다');
    expect(body).not.toHaveProperty('idempotencyKey');
    expect(JSON.stringify(body)).not.toContain('key-must-not-leak');
  });
});
