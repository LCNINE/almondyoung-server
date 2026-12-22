import { describe, it, expect, vi } from 'vitest';
import {
  ApiError,
  ConflictError,
  NetworkError,
  createApiClient,
} from './httpClient';
import { currentServerReach } from './serverStatus';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createApiClient', () => {
  it('attaches bearer auth + idempotency-key and returns parsed JSON', async () => {
    const doFetch = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response>
    >(async () => jsonResponse(200, { ok: true }));
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: doFetch as never,
    });
    const out = await client.request<{ ok: boolean }>({
      method: 'POST',
      path: '/inventory/adjust',
      body: { qty: 1 },
      idempotencyKey: 'idem-1',
    });
    expect(out).toEqual({ ok: true });
    const [url, init] = doFetch.mock.calls[0];
    expect(url).toBe('https://api.test/inventory/adjust');
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer TOK',
      'idempotency-key': 'idem-1',
    });
  });

  it('does not blindly retry a domain conflict', async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(409, { message: 'version conflict' }))
      .mockResolvedValueOnce(
        jsonResponse(409, { message: 'version conflict' })
      );
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: doFetch as never,
    });
    await expect(
      client.request({ path: '/x', idempotencyKey: 'k' })
    ).rejects.toThrow(/conflict/i);
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  // GlobalExceptionFilter 는 `{ success:false, error: <domain code>, message }` 를 응답 바디로
  // 낸다. errorMessage(context) 가 SKU_NOT_IN_SHIPMENT·OVERSCAN 등을 구분하려면 ConflictError
  // 가 그 `error` 코드를 들고 있어야 한다 — 지금까지는 message 만 살아남고 코드는 버려졌다.
  it('carries the server error code on a persisting 409', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(409, {
        success: false,
        error: 'SIMPLE_OUTBOUND_OVERSCAN',
        message:
          'Scan exceeds the remaining allocated quantity for this SKU by 1',
      })
    );
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: doFetch as never,
    });

    const error: unknown = await client
      .request({ path: '/x', idempotencyKey: 'k' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('SIMPLE_OUTBOUND_OVERSCAN');
    expect((error as ConflictError).message).toBe(
      'Scan exceeds the remaining allocated quantity for this SKU by 1'
    );
  });
});
it('preserves unknown or malformed errors as uncertain', () => {
  expect(new ConflictError('unknown').outcome).toBe('uncertain');
  expect(
    new ConflictError('changed', 'OPERATION_PAYLOAD_MISMATCH').outcome
  ).toBe('uncertain');
  expect(
    new ConflictError('too many', 'SIMPLE_OUTBOUND_OVERSCAN').outcome
  ).toBe('rejected');
});

it('작업자가 이미 다른 상자를 잡고 있다는 거절은 확정 거절이다 — 불확실로 두면 그 뒤 스캔이 전부 막힌다', () => {
  expect(new ConflictError('busy', 'WORKER_ACTIVE_CLAIM_EXISTS').outcome).toBe(
    'rejected'
  );
});

it('재고 배정 잠금 다툼·교착의 409 는 확정 거절이다 — 트랜잭션째 되돌아가 반영된 것이 없고, 다시 하면 된다', () => {
  for (const code of ['STOCK_ALLOCATION_BUSY', 'DEADLOCK_RETRY'])
    expect(new ConflictError('busy', code).outcome).toBe('rejected');
});

it('출고 작업에 잡힌 수와 기대 수량이 바뀐 조정 거절은 확정 거절이다', () => {
  for (const code of ['BATCH_CONTROLLED_STOCK', 'STOCK_QUANTITY_CHANGED'])
    expect(new ConflictError('refused', code).outcome).toBe('rejected');
});

it('classifies only the named inactive movement destination conflict as rejected', () => {
  expect(
    new ApiError('inactive destination', 409, 'MOVEMENT_DESTINATION_INACTIVE')
      .outcome
  ).toBe('rejected');
  expect(new ApiError('other conflict', 409, 'OTHER_409').outcome).toBe(
    'uncertain'
  );
});

it('classifies known barcode and unfinished-count refusals without trapping work', () => {
  for (const code of [
    'SIMPLE_OUTBOUND_BARCODE_UNKNOWN',
    'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
    'STOCKTAKING_COUNT_REQUIRED',
    'BAD_REQUEST',
    'CONFLICT',
  ])
    expect(new ConflictError('refused', code).outcome).toBe('rejected');
});

it('only classifies explicit force non-application as rejected and preserves generic auth uncertainty', () => {
  expect(
    new ConflictError('not applied', 'LOCATION_OUTBOUND_FORCE_NOT_APPLIED')
      .outcome
  ).toBe('rejected');
  expect(
    new ApiError('expired', 401, 'LOCATION_OUTBOUND_FORCE_NOT_APPLIED').outcome
  ).toBe('uncertain');
});

it.each([
  'SOURCE_STOCK_CHANGED',
  'PLAN_IDENTITY_CHANGED',
  'PLAN_NOT_DRAFT',
  'SHIPMENT_SNAPSHOT_CHANGED',
  'ALLOCATION_INVALID',
  'ELIGIBILITY_CHANGED',
  'SOURCE_INSUFFICIENT',
  'ACTIVE_WORK_REQUIRES_REVIEW',
  'REPLAN_LIMIT_REACHED',
  'BATCH_NOT_STARTED',
])(
  'preserves validated preparation reason %s without diagnostic extras',
  async (reasonCode) => {
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: async () =>
        jsonResponse(409, {
          code: 'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
          details: {
            reasonCode,
            recovery: 'retry_preparation',
            internal: 'private',
          },
        }),
    });
    await expect(client.request({ path: '/x' })).rejects.toMatchObject({
      outcome: 'rejected',
      preparation: { reasonCode, recovery: 'retry_preparation' },
    });
    const error = await client
      .request({ path: '/x' })
      .catch((e: ApiError) => e);
    if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
    expect(error.preparation).not.toHaveProperty('internal');
  }
);
it.each([
  [
    409,
    'NEW_UNKNOWN_CODE',
    { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'retry_preparation' },
    'uncertain',
  ],
  [409, 'PICKING_COMPONENT_CHANGED_RETRY', {}, 'uncertain'],
  [
    503,
    'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
    { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'retry_preparation' },
    'uncertain',
  ],
  [
    409,
    'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
    { reasonCode: 'NEW_REASON', recovery: 'retry_preparation' },
    'rejected',
  ],
  [
    409,
    'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
    { reasonCode: 'SOURCE_INSUFFICIENT', recovery: 'automatic' },
    'rejected',
  ],
  [409, 'SIMPLE_OUTBOUND_PLAN_INVALIDATED', null, 'rejected'],
] as const)(
  'filters unsupported preparation details (%s %s %j)',
  async (status, code, details, outcome) => {
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: async () => jsonResponse(status, { code, details }),
    });
    const error = await client
      .request({ path: '/x' })
      .catch((e: ApiError) => e);
    expect(error).toMatchObject({ outcome });
    if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
    expect(error.preparation).toBeUndefined();
  }
);

describe('409 errors body and rejected codes (#987)', () => {
  it('409 본문의 errors 를 ConflictError.errors 로 싣는다(배치 시작 차단 목록)', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: (async () =>
        jsonResponse(409, {
          code: 'BATCH_START_BLOCKED',
          message: 'x',
          errors: [{ shipmentId: 's1', reason: 'STOCK_SHORT' }],
        })) as never,
    });
    const error = await client
      .request({ method: 'POST', path: '/picking/v2/starts' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).errors).toEqual([
      { shipmentId: 's1', reason: 'STOCK_SHORT' },
    ]);
    expect((error as ConflictError).outcome).toBe('rejected');
  });

  it.each([
    'LABEL_REPRINT_REQUIRED',
    'LABEL_CONTENT_CHANGED',
    'WAYBILL_STALE',
    'WAYBILL_NOT_DISPATCHABLE',
    'WAYBILL_LABEL_NOT_ALLOCATED',
  ])('%s 409 는 rejected — 오프라인 작업 큐가 재시도하지 않는다', (code) => {
    expect(new ConflictError('m', code).outcome).toBe('rejected');
  });

  it.each([
    'BATCH_NOT_JOINABLE',
    'SHIPMENT_ACTIVE_WORK_ITEM',
    'OUTBOUND_BATCH_CART_CAPACITY_EXCEEDED',
    'WORK_ITEM_TOTE_RELEASE_REQUIRED',
    'WORK_ITEM_DISPATCH_EXISTS',
    'WORK_ITEM_ALLOCATED',
    'OUTBOUND_BATCH_STARTED_RETRY',
    'PICKING_SESSION_NOT_ACTIVE',
    'BATCH_JOIN_BLOCKED',
  ])('%s 409 는 확정 거절 (#988)', (code) => {
    expect(new ConflictError('m', code).outcome).toBe('rejected');
  });

  it.each([
    'SHIPMENT_WITHDRAWN',
    'SHIPMENT_ALREADY_WITHDRAWING',
    'SHIPMENT_NOT_WITHDRAWING',
    'REMOVAL_NOT_PENDING',
    'RETURN_BIN_UNKNOWN',
    'RETURN_BIN_WAREHOUSE_MISMATCH',
    'RETURN_BIN_ITEM_NOT_FOUND',
    'RETURN_BIN_ITEM_SHORT',
    'RETURN_LOCATION_MISMATCH',
    'RETURN_LOCATION_REQUIRED',
    'WITHDRAWAL_WAYBILL_NOT_VOIDABLE',
    'SHIPMENT_LINE_INSPECTION_STALE',
  ])('%s 409 는 확정 거절 (#989)', (code) => {
    expect(new ConflictError('m', code).outcome).toBe('rejected');
  });

  it('등록 안 된 바구니 조회(404 RETURN_BIN_UNKNOWN)도 확정 거절 — 다시 보내도 같다', () => {
    expect(
      new ApiError('GET /return-bins/RB-x → 404', 404, 'RETURN_BIN_UNKNOWN')
        .outcome
    ).toBe('rejected');
  });
});

describe('서버 도달 기록(상태바 «서버»)', () => {
  it('fetch 가 던지면 down, 응답이 오면(4xx 여도) up', async () => {
    const doFetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })
      );
    const api = createApiClient({
      baseUrl: 'https://core.test',
      getToken: async () => 't',
      authMode: 'bearer',
      doFetch: doFetch as never,
    });
    const failure = await api.request({ path: '/x' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NetworkError);
    expect(failure).not.toBeInstanceOf(ApiError);
    expect((failure as Error).message).toBe('network');
    expect(currentServerReach()).toBe('down');
    await expect(api.request({ path: '/x' })).rejects.toBeInstanceOf(ApiError);
    expect(currentServerReach()).toBe('up');
  });

  it('다른 서버를 부르는 클라이언트는 기록하지 않는다', async () => {
    const api = createApiClient({
      baseUrl: 'https://user.test',
      getToken: async () => 't',
      authMode: 'bearer',
      reportReach: false,
      doFetch: vi.fn().mockRejectedValue(new TypeError('network')) as never,
    });

    expect(currentServerReach()).toBe('up');
    await expect(api.request({ path: '/x' })).rejects.toBeInstanceOf(
      NetworkError
    );
    expect(currentServerReach()).toBe('up');
  });
});

it('403 본문의 요구 권한을 오류에 싣고 확정 거절로 분류한다', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: async () => 'TOK',
    authMode: 'bearer',
    doFetch: async () =>
      jsonResponse(403, {
        code: 'FORBIDDEN',
        message: 'Permission required',
        requiredPermissions: ['inventory.stock.adjust', 7],
      }),
  });
  const error = await client
    .request({ method: 'POST', path: '/inventory/stocks/adjust' })
    .catch((e: unknown) => e);
  if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
  expect(error.status).toBe(403);
  expect(error.requiredPermissions).toEqual(['inventory.stock.adjust']);
  expect(error.outcome).toBe('rejected');
});

it('403 이 아닌 응답의 requiredPermissions 는 읽지 않는다', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: async () => 'TOK',
    authMode: 'bearer',
    doFetch: async () =>
      jsonResponse(400, { requiredPermissions: ['inventory.stock.adjust'] }),
  });
  const error = await client.request({ path: '/x' }).catch((e: unknown) => e);
  if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
  expect(error.requiredPermissions).toBeUndefined();
});

it.each([undefined, 'Forbidden', 'FORBIDDEN', 'UNKNOWN'])(
  'rejects 403 regardless of code %s',
  (code) => {
    expect(new ApiError('denied', 403, code).outcome).toBe('rejected');
  }
);

it('출고 판정이 거절한 마지막 스캔은 확정 거절로 본다', () => {
  for (const code of [
    'SHIPMENT_NOT_DISPATCHABLE',
    'SHIPMENT_NOT_INSPECTION_READY',
    'SHIPMENT_SESSION_NOT_ACTIVE',
    'SHIPMENT_PACKER_LEASE_REQUIRED',
  ])
    expect(new ConflictError('refused', code).outcome).toBe('rejected');
});

describe('출고 저장 경로의 409', () => {
  const client = (body: unknown) =>
    createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: async () => jsonResponse(409, body),
    });
  const failure = async (path: string, body: unknown) => {
    const error = await client(body)
      .request({ method: 'POST', path })
      .catch((e: unknown) => e);
    if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
    return error;
  };

  it.each([
    'simple-outbound-scans',
    'simple-outbound-forces',
    'location-outbound-scans',
    'location-outbound-forces',
    'simple-outbound-resets',
  ])('%s: 목록에 없는 코드도 반영 안 된 거절이다', async (route) => {
    const error = await failure(`/shipments/s1/${route}`, {
      code: 'SOMETHING_NEW',
      error: 'SOMETHING_NEW',
    });
    expect(error.outcome).toBe('rejected');
    expect(error.notApplied).toBe(true);
    expect(error.retryable).toBe(false);
  });

  it('같은 키가 아직 처리 중이면 결과 모름으로 두고 다시 보낸다', async () => {
    const error = await failure('/shipments/s1/simple-outbound-scans', {
      code: 'FULFILLMENT_COMMAND_IN_PROGRESS',
    });
    expect(error.outcome).toBe('uncertain');
    expect(error.notApplied).toBe(false);
    expect(error.retryable).toBe(true);
  });

  it('같은 키에 다른 요청이 저장돼 있으면 결과 모름으로 둔다', async () => {
    const error = await failure('/shipments/s1/location-outbound-forces', {
      code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
    });
    expect(error.outcome).toBe('uncertain');
    expect(error.notApplied).toBe(false);
  });

  it('코드 없는 409 는 결과 모름으로 둔다', async () => {
    const error = await failure('/shipments/s1/simple-outbound-scans', {});
    expect(error.outcome).toBe('uncertain');
  });

  it.each([
    '/shipments/s1/location-outbound-starts',
    '/shipments/s1/location-outbound-force-resolutions',
    '/shipments/s1/simple-outbound-scans/extra',
  ])('다른 경로의 모르는 409 는 그대로 결과 모름이다: %s', async (path) => {
    const error = await failure(path, { code: 'SOMETHING_NEW' });
    expect(error.outcome).toBe('uncertain');
    expect(error.notApplied).toBe(false);
  });
});

describe('관리자 화면에 남긴 거절', () => {
  const failure = async (path: string, body: unknown) => {
    const error = await createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'TOK',
      authMode: 'bearer',
      doFetch: async () => jsonResponse(409, body),
    })
      .request({ method: 'POST', path })
      .catch((e: unknown) => e);
    if (!(error instanceof ApiError)) throw new Error('Expected ApiError');
    return error;
  };

  it('출고 저장 경로가 남겼다고 알리면 그 사실을 들고 온다', async () => {
    const error = await failure('/shipments/s1/simple-outbound-scans', {
      code: 'SHIPMENT_TOTE_NOT_RELEASED',
      rejectionRecorded: true,
    });
    expect(error.rejectionRecorded).toBe(true);
  });

  it('알리지 않았으면 남기지 않은 것으로 본다', async () => {
    const error = await failure('/shipments/s1/simple-outbound-scans', {
      code: 'SHIPMENT_TOTE_NOT_RELEASED',
    });
    expect(error.rejectionRecorded).toBe(false);
  });

  it('출고 저장 경로가 아니면 표시가 있어도 믿지 않는다', async () => {
    const error = await failure('/shipments/s1/location-outbound-starts', {
      code: 'SHIPMENT_TOTE_NOT_RELEASED',
      rejectionRecorded: true,
    });
    expect(error.rejectionRecorded).toBe(false);
  });
});
