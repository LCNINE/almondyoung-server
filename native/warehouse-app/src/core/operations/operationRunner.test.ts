import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createOperationStore } from './operationStore';
import { createOperationRunner, storedRejection } from './operationRunner';
import {
  ApiError,
  ConflictError,
  NetworkError,
  type ApiClient,
} from '../data/httpClient';
import { workStatus } from './workStatus';
import { isBoxCheck } from './boxChecks';
import { unsentCount } from '../../station/status/statusBarItems';
import {
  errorMessage,
  OPERATION_ABANDONED_MESSAGE,
} from '../data/errorMessage';

describe('durable requests', () => {
  it('replays same operation after commit and lost response without applying twice', async () => {
    const applied = new Map<string, unknown>();
    let stock = 0;
    const sent: string[] = [];
    const api: ApiClient = {
      request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
        sent.push(o.idempotencyKey!);
        if (!applied.has(o.idempotencyKey!)) {
          stock += 2;
          applied.set(o.idempotencyKey!, { stock });
          throw new TypeError('lost response');
        }
        return applied.get(o.idempotencyKey!) as T;
      },
    };
    const runner = createOperationRunner({
      api,
      store: createOperationStore(crypto.randomUUID()),
      getScope: async () => 'actor|server',
      wait: async () => {},
    });
    const result = await runner.request({
      method: 'POST',
      path: '/inventory/stocks/adjust',
      body: {
        skuId: 's',
        warehouseId: 'w',
        locationId: 'l',
        delta: 2,
        reason: 'found',
      },
      idempotencyKey: 'one',
    });
    expect(result).toEqual({ stock: 2 });
    expect(stock).toBe(2);
    expect(sent).toEqual(['one', 'one']);
  });
  it('표시 이름은 기기 기록에만 남고 서버로 보내는 본문·재시도 본문에는 없다', async () => {
    const sent: Array<Parameters<ApiClient['request']>[0]> = [];
    let first = true;
    const api: ApiClient = {
      request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
        sent.push(o);
        if (first) {
          first = false;
          throw new TypeError('lost response');
        }
        return { ok: true } as T;
      },
    };
    const store = createOperationStore(crypto.randomUUID());
    const runner = createOperationRunner({
      api,
      store,
      getScope: async () => 'actor|server',
      wait: async () => {},
    });
    await runner.request({
      method: 'POST',
      path: '/inventory/stocks/adjust',
      body: {
        skuId: 's',
        warehouseId: 'w',
        locationId: 'l',
        delta: 2,
        reason: 'found',
      },
      idempotencyKey: 'named',
      summary: '데모 상품 11 +2개',
    });
    expect(await store.get('named')).toMatchObject({
      summary: '데모 상품 11 +2개',
    });
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request).not.toHaveProperty('summary');
      expect(JSON.stringify(request.body)).not.toContain('데모 상품');
    }
  });
  it('storage failure prevents sending', async () => {
    const api: ApiClient = { request: vi.fn() };
    const store = createOperationStore(crypto.randomUUID());
    vi.spyOn(store, 'begin').mockRejectedValue(new Error('disk full'));
    const runner = createOperationRunner({
      api,
      store,
      getScope: async () => 'a',
      wait: async () => {},
    });
    await expect(
      runner.request({
        method: 'POST',
        path: '/movement/move',
        body: { warehouseId: 'w' },
        idempotencyKey: 'x',
      })
    ).rejects.toThrow('disk full');
    expect(api.request).not.toHaveBeenCalled();
  });
  it('old unresolved work is preserved without automatic replay', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'a',
      resource: 'adjust:s:l',
      method: 'POST',
      path: '/inventory/stocks/adjust',
      bodyJson: '{}',
      createdAt: Date.now() - 30 * 86400000,
    });
    const api: ApiClient = { request: vi.fn() };
    const runner = createOperationRunner({
      api,
      store,
      getScope: async () => 'a',
      wait: async () => {},
    });
    await runner.retryPending();
    expect(api.request).not.toHaveBeenCalled();
    expect(await store.pending('a')).toHaveLength(1);
  });
});

it('settles a second window from the terminal record even after it leaves pending', async () => {
  const name = crypto.randomUUID(),
    storeA = createOperationStore(name),
    storeB = createOperationStore(name);
  let release!: (v: unknown) => void;
  const api: ApiClient = {
    request: vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    ) as ApiClient['request'],
  };
  const a = createOperationRunner({
      api,
      store: storeA,
      getScope: async () => 'a',
    }),
    b = createOperationRunner({
      api,
      store: storeB,
      getScope: async () => 'a',
    });
  const request = {
    method: 'POST',
    path: '/inventory/stocks/adjust',
    body: { delta: 1 },
    idempotencyKey: 'same',
  };
  const first = a.request(request);
  await vi.waitFor(() => expect(api.request).toHaveBeenCalledTimes(1));
  const second = b.request(request);
  await vi.waitFor(async () =>
    expect((await storeB.get('same'))?.status).toBe('sending')
  );
  release({ ok: true });
  await expect(first).resolves.toEqual({ ok: true });
  await b.retryPending();
  await expect(second).resolves.toEqual({ ok: true });
  expect(api.request).toHaveBeenCalledTimes(1);
});
it('never downgrades confirmed work after the account disappears during notification', async () => {
  const store = createOperationStore(crypto.randomUUID());
  let lost = false;
  const finish = store.finish;
  vi.spyOn(store, 'finish').mockImplementation(async (...args) => {
    await finish(...args);
    if (args[1] === 'confirmed') lost = true;
  });
  const runner = createOperationRunner({
    store,
    getScope: async () => {
      if (lost) throw new Error('logged out');
      return 'a';
    },
    api: { request: async <T>() => ({ ok: true }) as T },
  });
  void runner.request({
    method: 'POST',
    path: '/inventory/stocks/adjust',
    body: { delta: 1 },
    idempotencyKey: 'x',
  });
  await vi.waitFor(async () =>
    expect((await store.get('x'))?.status).toBe('confirmed')
  );
  await store.finish('x', 'uncertain');
  expect((await store.get('x'))?.result).toEqual({ ok: true });
});
it('binds the token at transport to the persisted actor before any write', async () => {
  const store = createOperationStore(crypto.randomUUID());
  let actor = 'a';
  let sent = 0;
  const finish = store.finish;
  vi.spyOn(store, 'finish').mockImplementation(async (...args) => {
    await finish(...args);
    if (args[1] === 'sending') actor = 'b';
  });
  const runner = createOperationRunner({
    store,
    getScope: async () => actor,
    assertPrincipal: async (token, scope) => {
      if (token !== scope) throw new Error('account changed');
    },
    api: {
      request: async <T>(opts: Parameters<ApiClient['request']>[0]) => {
        await opts.beforeSend?.(actor);
        sent++;
        return {} as T;
      },
    },
    wait: async () => {},
  });
  void runner.request({
    method: 'POST',
    path: '/inventory/stocks/adjust',
    body: { delta: 1 },
    idempotencyKey: 'x',
  });
  await vi.waitFor(async () =>
    expect((await store.get('x'))?.status).toBe('uncertain')
  );
  expect(sent).toBe(0);
  expect((await store.get('x'))?.scope).toBe('a');
});

it('위치 출고의 마지막 응답 유실은 같은 위치·본문·키로 재확인한다', async () => {
  const store = createOperationStore(crypto.randomUUID());
  const sent: Array<{ path: string; key?: string; body?: string }> = [];
  const applied = new Set<string>();
  let picked = 0;
  const state = {
    shipmentId: 's',
    warehouseId: 'w',
    status: 'shipped',
    workItemStatus: 'completed',
    dispatchAttemptId: 'dispatch',
    lines: [
      {
        shipmentLineId: 'l',
        skuId: 'sku',
        qty: 2,
        pickedQty: 2,
        inspectedQty: 2,
      },
    ],
    sources: [],
  };
  const api: ApiClient = {
    request: async <T>(input: Parameters<ApiClient['request']>[0]) => {
      sent.push({
        path: input.path,
        key: input.idempotencyKey,
        body: input.bodyJson,
      });
      if (!applied.has(input.idempotencyKey!)) {
        applied.add(input.idempotencyKey!);
        picked += 2;
        throw new TypeError('lost response');
      }
      return state as T;
    },
  };
  const runner = createOperationRunner({
    api,
    store,
    getScope: async () => 'scope',
    wait: async () => {},
  });
  const body = {
    warehouseId: 'w',
    sourceLocationId: 'B',
    barcode: '8801',
    quantity: 2,
  };
  await expect(
    runner.request({
      method: 'POST',
      path: '/shipments/s/location-outbound-scans',
      body,
      idempotencyKey: 'same',
    })
  ).resolves.toEqual(state);
  expect(picked).toBe(2);
  expect(sent).toEqual([
    {
      path: '/shipments/s/location-outbound-scans',
      key: 'same',
      body: JSON.stringify(body),
    },
    {
      path: '/shipments/s/location-outbound-scans',
      key: 'same',
      body: JSON.stringify(body),
    },
  ]);
});
it('구형 미확인 출고는 새 위치 계약으로 변경하지 않고 원래 본문을 재생한다', async () => {
  const store = createOperationStore(crypto.randomUUID());
  const bodyJson = JSON.stringify({ barcode: '8801', quantity: 1 });
  await store.begin({
    id: 'old-key',
    scope: 'scope',
    resource: '/shipments/s',
    path: '/shipments/s/simple-outbound-scans',
    method: 'POST',
    bodyJson,
    createdAt: Date.now(),
  });
  const api: ApiClient = {
    request: vi.fn(async () => ({
      shipmentId: 's',
      status: 'shipped',
      lines: [],
    })) as ApiClient['request'],
  };
  const runner = createOperationRunner({
    api,
    store,
    getScope: async () => 'scope',
    wait: async () => {},
  });
  await runner.retryPending();
  expect(api.request).toHaveBeenCalledWith(
    expect.objectContaining({
      path: '/shipments/s/simple-outbound-scans',
      bodyJson,
      idempotencyKey: 'old-key',
    })
  );
  expect((await store.get('old-key'))?.status).toBe('confirmed');
});
for (const path of [
  '/shipments/s/location-outbound-starts',
  '/shipments/s/location-outbound-forces',
  '/stocktaking/count-items',
  '/purchase-orders/po-1/inspections',
  '/inbound/putaway/cancel',
  '/inbound/putaway/batch',
  '/inbound/putaway/undo',
  '/movement/usual-shelf',
]) {
  it(`${path} 저장 실패 시 HTTP 요청을 보내지 않는다`, async () => {
    const store = createOperationStore(crypto.randomUUID());
    vi.spyOn(store, 'begin').mockRejectedValue(new Error('disk full'));
    const api: ApiClient = { request: vi.fn() };
    const runner = createOperationRunner({
      api,
      store,
      getScope: async () => 'scope',
    });
    await expect(
      runner.request({ method: 'POST', path, body: {}, idempotencyKey: 'k' })
    ).rejects.toThrow('disk full');
    expect(api.request).not.toHaveBeenCalled();
  });
}

it.each([undefined, 'FORBIDDEN'])(
  'settles a first adjustment 403 and allows inbound (%s)',
  async (code) => {
    const store = createOperationStore(crypto.randomUUID());
    const inbound = {
      id: 'receipt',
      lines: [{ id: 'line', skuId: 's', quantity: 1 }],
    };
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          if (o.path === '/inventory/stocks/adjust')
            throw new ApiError('denied', 403, code, undefined, undefined, [
              'inventory.stock.adjust',
            ]);

          return inbound as T;
        },
      },
    });
    const request = {
      method: 'POST',
      path: '/inventory/stocks/adjust',
      body: { skuId: 's', locationId: 'l', delta: 1 },
      idempotencyKey: 'denied',
    };
    const error = await runner.request(request).catch((e: unknown) => e);

    expect(error).toMatchObject({
      status: 403,
      outcome: 'rejected',
      requiredPermissions: ['inventory.stock.adjust'],
    });
    expect(errorMessage(error, 'adjust')).toBe(
      '재고 조정 권한이 없어요. 관리자에게 요청해 주세요.'
    );
    expect(await store.get('denied')).toMatchObject({
      status: 'rejected',
      errorStatus: 403,
    });
    expect(await store.pending('a')).toEqual([]);
    await vi.waitFor(() => expect(runner.getSnapshot()).toEqual([]));
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
    expect(unsentCount(runner.getSnapshot(), Date.now())).toBe(0);
    await expect(runner.request(request)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      runner.request({
        method: 'POST',
        path: '/inbound/simple',
        body: { warehouseId: 'w' },
        idempotencyKey: 'inbound',
      })
    ).resolves.toEqual(inbound);
  }
);

it('keeps adjustment uncertainty when a network loss is followed by 403', async () => {
  const store = createOperationStore(crypto.randomUUID());
  let calls = 0;
  const runner = createOperationRunner({
    store,
    getScope: async () => 'a',
    wait: async () => {},
    api: {
      request: async () => {
        calls += 1;

        if (calls === 1) throw new NetworkError('response lost');

        throw new ApiError('denied', 403);
      },
    },
  });
  const settled = vi.fn();
  void runner
    .request({
      method: 'POST',
      path: '/inventory/stocks/adjust',
      body: { skuId: 's', locationId: 'l', delta: 1 },
      idempotencyKey: 'lost',
    })
    .then(settled, settled);

  await vi.waitFor(async () =>
    expect(await store.get('lost')).toMatchObject({
      status: 'uncertain',
      attempts: 2,
      errorStatus: 403,
      leaseExpiresAt: 0,
    })
  );
  expect(settled).not.toHaveBeenCalled();
  expect(await store.pending('a')).toHaveLength(1);
  expect(workStatus(runner.getSnapshot(), Date.now())).toMatchObject({
    blocksWork: true,
  });
  expect(workStatus(runner.getSnapshot(), Date.now()).message).toMatch(
    /권한이 없어 재고 조정 1건.*의 처리 결과를 확인하지 못했어요/
  );
  expect(unsentCount(runner.getSnapshot(), Date.now())).toBe(1);

  const restored = createOperationRunner({
    store,
    getScope: async () => 'a',
    api: {
      request: async () => {
        throw new ApiError('denied', 403);
      },
    },
  });
  await restored.restore();
  await restored.retryPending();
  expect(await store.get('lost')).toMatchObject({
    status: 'uncertain',
    attempts: 3,
  });
});

describe.each(['STOCK_ALLOCATION_BUSY', 'DEADLOCK_RETRY'])(
  '잠금 다툼 %s',
  (code) => {
    const request = {
      method: 'POST',
      path: '/inventory/stocks/adjust',
      body: { skuId: 's', locationId: 'l', delta: 1 },
      idempotencyKey: 'busy',
    };
    const runnerOf = (send: ApiClient['request']) => {
      const store = createOperationStore(crypto.randomUUID());
      const runner = createOperationRunner({
        store,
        getScope: async () => 'a',
        wait: async () => {},
        api: { request: send },
      });

      return { runner, store };
    };

    it('첫 시도에서 받으면 거절이다', async () => {
      const { runner, store } = runnerOf(
        vi.fn().mockRejectedValueOnce(new ConflictError('busy', code))
      );

      await expect(runner.request(request)).rejects.toMatchObject({ code });
      expect((await store.get('busy'))?.status).toBe('rejected');
    });

    it('이미 보냈던 작업이면 결과 모름으로 남기고 같은 키로 다시 확인한다', async () => {
      const send = vi
        .fn()
        .mockRejectedValueOnce(new NetworkError('response lost'))
        .mockRejectedValueOnce(new ConflictError('busy', code))
        .mockResolvedValueOnce({ eventId: 'e' });
      const { runner, store } = runnerOf(send);
      const settled = vi.fn();
      const sent = runner.request(request);

      void sent.then(settled, settled);
      await vi.waitFor(async () =>
        expect(await store.get('busy')).toMatchObject({
          status: 'uncertain',
          attempts: 2,
          errorCode: code,
          leaseExpiresAt: 0,
        })
      );
      expect(settled).not.toHaveBeenCalled();
      expect(workStatus(runner.getSnapshot(), Date.now())).toMatchObject({
        blocksWork: true,
        message: expect.stringContaining('처리 여부를 확인하고 있어요'),
      });

      await runner.retryPending();
      await expect(sent).resolves.toEqual({ eventId: 'e' });
      expect(send.mock.calls.map(([sent]) => sent.idempotencyKey)).toEqual([
        'busy',
        'busy',
        'busy',
      ]);
    });
  }
);

describe('location force resolution', () => {
  const path = '/shipments/s/location-outbound-forces';
  const resolutionPath = '/shipments/s/location-outbound-force-resolutions';
  const body = {
    warehouseId: 'w',
    reason: 'checked',
    items: [{ shipmentLineId: 'l', sourceLocationId: 'B', quantity: 2 }],
  };
  const confirmed = {
    shipmentId: 's',
    warehouseId: 'w',
    status: 'shipped',
    workItemStatus: 'completed',
    dispatchAttemptId: 'd',
    lines: [
      {
        shipmentLineId: 'l',
        skuId: 'sku',
        qty: 2,
        pickedQty: 2,
        inspectedQty: 2,
      },
    ],
    sources: [],
  };
  const rejected = {
    outcome: 'rejected',
    code: 'LOCATION_OUTBOUND_FORCE_NOT_APPLIED',
  };
  async function savedForce(name = crypto.randomUUID(), savedPath = path) {
    const store = createOperationStore(name);
    await store.begin({
      id: 'force-key',
      scope: 'a',
      resource: '/shipments/s',
      method: 'POST',
      path: savedPath,
      bodyJson: JSON.stringify(body),
      createdAt: Date.now(),
    });
    await store.finish('force-key', 'uncertain');
    return store;
  }
  it('resolves an initial lost response with the original key/body and durably rejects its waiting promise', async () => {
    const store = createOperationStore(crypto.randomUUID());
    const sent: Parameters<ApiClient['request']>[0][] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o);
          if (o.path === path) throw new TypeError('response lost');
          return rejected as T;
        },
      },
    });
    const request = runner
      .request({ method: 'POST', path, body, idempotencyKey: 'force-key' })
      .catch((e) => e);
    await vi.waitFor(async () =>
      expect((await store.get('force-key'))?.status).toBe('rejected')
    );
    expect(await request).toMatchObject({
      code: 'LOCATION_OUTBOUND_FORCE_NOT_APPLIED',
    });
    expect(sent.map((o) => o.path)).toEqual([path, resolutionPath]);
    expect(
      sent.every(
        (o) =>
          o.idempotencyKey === 'force-key' &&
          o.bodyJson === JSON.stringify(body)
      )
    ).toBe(true);
    expect(await store.pending('a')).toEqual([]);
  });
  it('관리자가 버린 강제출고는 결과 확인 요청이 거절을 받으면 거기서 끝나고 다시 묻지 않는다', async () => {
    const store = await savedForce();
    const sent: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async (o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o.path);
          throw new ConflictError(
            '관리자가 버린 작업이에요.',
            'OPERATION_ABANDONED'
          );
        },
      },
    });
    await runner.retryPending();
    expect(sent).toEqual([resolutionPath]);
    const saved = await store.get('force-key');
    expect(saved).toMatchObject({
      status: 'rejected',
      errorCode: 'OPERATION_ABANDONED',
    });
    expect(errorMessage(storedRejection(saved!), 'outbound')).toBe(
      OPERATION_ABANDONED_MESSAGE
    );
  });
  it('restores a version 1 uncertain record and confirms without reexecuting force after permission revocation', async () => {
    const name = crypto.randomUUID();
    await savedForce(name);
    const store = createOperationStore(name);
    const sent: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o.path);
          return { outcome: 'confirmed', result: confirmed } as T;
        },
      },
    });
    await runner.restore();
    await runner.retryPending();
    expect(sent).toEqual([resolutionPath]);
    expect(await store.get('force-key')).toMatchObject({
      status: 'confirmed',
      result: confirmed,
      path,
      bodyJson: JSON.stringify(body),
    });
  });
  it('rechecks the same resolution after response loss without ever reexecuting the original force', async () => {
    const store = await savedForce();
    let lost = true;
    const sent: Parameters<ApiClient['request']>[0][] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o);
          if (lost) throw new NetworkError('lost');
          return rejected as T;
        },
      },
    });
    await runner.retryPending();
    expect((await store.get('force-key'))?.status).toBe('uncertain');
    lost = false;
    await runner.retryPending();
    expect((await store.get('force-key'))?.status).toBe('rejected');
    expect(sent.map((o) => o.path)).toEqual([resolutionPath, resolutionPath]);
    expect(
      sent.every(
        (o) =>
          o.idempotencyKey === 'force-key' &&
          o.bodyJson === JSON.stringify(body)
      )
    ).toBe(true);
  });
  it.each([
    undefined,
    {},
    { outcome: 'rejected', code: 'Forbidden' },
    { outcome: 'confirmed', result: {} },
    { outcome: 'confirmed', result: { ...confirmed, shipmentId: 'other' } },
    { outcome: 'confirmed', result: { ...confirmed, warehouseId: 'other' } },
  ])('keeps malformed resolution %j uncertain', async (value) => {
    const store = await savedForce();
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: { request: async <T>() => value as T },
    });
    await runner.retryPending();
    expect((await store.get('force-key'))?.status).toBe('uncertain');
  });
  it.each([401, 403, 404, 409, 500])(
    'keeps resolver HTTP %i uncertain even for generic rejected error codes',
    async (status) => {
      const store = await savedForce();
      const runner = createOperationRunner({
        store,
        getScope: async () => 'a',
        wait: async () => {},
        api: {
          request: async () => {
            throw new ApiError('failed', status, 'BAD_REQUEST');
          },
        },
      });
      await runner.retryPending();
      expect((await store.get('force-key'))?.status).toBe('uncertain');
    }
  );
  it('does not persist or settle a resolution after switching accounts', async () => {
    const store = await savedForce();
    let actor = 'a';
    const runner = createOperationRunner({
      store,
      getScope: async () => actor,
      api: {
        request: async <T>() => {
          actor = 'b';
          return rejected as T;
        },
      },
    });
    await runner.retryPending();
    expect((await store.get('force-key'))?.status).toBe('uncertain');
  });
  it('does not send another account’s saved force', async () => {
    const store = await savedForce();
    let sends = 0;
    const runner = createOperationRunner({
      store,
      getScope: async () => 'b',
      api: {
        request: async <T>() => {
          sends++;
          return rejected as T;
        },
      },
    });
    await runner.retryPending();
    expect(sends).toBe(0);
    expect((await store.get('force-key'))?.status).toBe('uncertain');
  });
  it('requires the original principal at resolver transport', async () => {
    const store = await savedForce();
    let sends = 0;
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      assertPrincipal: async () => {
        throw new Error('changed principal');
      },
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          await o.beforeSend?.('b');
          sends++;
          return rejected as T;
        },
      },
    });
    await runner.retryPending();
    expect(sends).toBe(0);
    expect((await store.get('force-key'))?.status).toBe('uncertain');
  });
  it('preserves unresolved work if terminal persistence fails', async () => {
    const store = await savedForce();
    const finish = store.finish;
    vi.spyOn(store, 'finish').mockImplementation(async (...args) => {
      if (args[1] === 'rejected') throw new Error('disk full');
      return finish(...args);
    });
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: { request: async <T>() => rejected as T },
    });
    await expect(runner.retryPending()).rejects.toThrow('disk full');
    expect(await store.pending('a')).toHaveLength(1);
  });
  it('does not overwrite a lease claimed by another window while resolving', async () => {
    const store = await savedForce();
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      api: {
        request: async <T>() => {
          await store.claim(
            'force-key',
            'a',
            'other-window',
            Date.now() + 21000
          );
          return rejected as T;
        },
      },
    });
    await expect(runner.retryPending()).rejects.toThrow();
    expect((await store.get('force-key'))?.status).not.toBe('rejected');
  });
  it('uses the status after claiming the lease when another window sent force between the read and claim', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'force-key',
      scope: 'a',
      resource: '/shipments/s',
      method: 'POST',
      path,
      bodyJson: JSON.stringify(body),
      createdAt: Date.now(),
    });
    const claim = store.claim;
    let raced = false;
    vi.spyOn(store, 'claim').mockImplementation(async (...args) => {
      if (!raced) {
        raced = true;
        await store.finish('force-key', 'sending');
        await store.finish('force-key', 'uncertain');
      }
      return claim(...args);
    });
    const sent: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o.path);
          return rejected as T;
        },
      },
    });
    await runner.retryPending();
    expect(sent).toEqual([resolutionPath]);
    expect((await store.get('force-key'))?.status).toBe('rejected');
  });
  it('retains legacy simple force path and body on uncertain replay', async () => {
    const oldPath = '/shipments/s/simple-outbound-forces';
    const store = await savedForce(crypto.randomUUID(), oldPath);
    const sent: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      api: {
        request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
          sent.push(o.path);
          return confirmed as T;
        },
      },
    });
    await runner.retryPending();
    expect(sent).toEqual([oldPath]);
    expect((await store.get('force-key'))?.status).toBe('confirmed');
  });
});

describe('inbound workflow rejection outcomes', () => {
  const codes = [
    'INBOUND_ORIGIN_STOCK_PROTECTED',
    'INBOUND_ORIGIN_STOCK_INCONSISTENT',
    'INBOUND_PUTAWAY_DESTINATION_INVALID',
  ];
  it.each(codes)(
    'settles %s from the original saved request as rejected',
    async (code) => {
      const store = createOperationStore(crypto.randomUUID());
      const runner = createOperationRunner({
        store,
        getScope: async () => 'a',
        api: {
          request: async () => {
            throw new ApiError('rejected', 409, code);
          },
        },
      });
      expect(new ApiError('rejected', 409, code).outcome).toBe('rejected');
      await expect(
        runner.request({
          path: '/movement/move',
          method: 'POST',
          body: { warehouseId: 'w' },
          idempotencyKey: 'original',
        })
      ).rejects.toMatchObject({ code, outcome: 'rejected' });
      expect((await store.get('original'))?.status).toBe('rejected');
    }
  );
  it.each([401, 408, 429, 500])(
    'keeps protected code with status %s uncertain',
    (status) => {
      expect(new ApiError('unknown', status, codes[0]).outcome).toBe(
        'uncertain'
      );
    }
  );
  it('does not treat an unknown 409 as a rejection', () => {
    expect(new ApiError('unknown', 409, 'UNRECOGNIZED_CODE').outcome).toBe(
      'uncertain'
    );
  });
});

it.each([
  [
    'INBOUND_ORIGIN_STOCK_PROTECTED',
    '이 상품은 적치 대기 중이에요. 적치에서 처리해 주세요.',
  ],
  [
    'INBOUND_ORIGIN_STOCK_INCONSISTENT',
    '입고 기록과 현재 재고가 맞지 않아요. 입고내역과 실물을 확인해 주세요.',
  ],
  [
    'INBOUND_PUTAWAY_DESTINATION_INVALID',
    '같은 창고의 일반 로케이션을 선택해 주세요.',
  ],
])(
  'guides %s even when replay settles it as ApiError status 400',
  (code, message) => {
    expect(
      errorMessage(
        new ApiError('작업이 반영되지 않았어요.', 400, code),
        'movement'
      )
    ).toBe(message);
  }
);

it('persists preparation metadata for live rejection and restarted same-key replay', async () => {
  const name = crypto.randomUUID();
  const store = createOperationStore(name);
  let sends = 0;
  const preparation = {
    reasonCode: 'SOURCE_INSUFFICIENT',
    recovery: 'retry_preparation',
  } as const;
  const api: ApiClient = {
    request: async () => {
      sends++;
      throw new ApiError(
        'blocked',
        409,
        'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
        preparation
      );
    },
  };
  const options = {
    api,
    store,
    getScope: async () => 'actor|server',
    wait: async () => {},
  };
  const request = {
    method: 'POST',
    path: '/shipments/s/location-outbound-starts',
    body: { warehouseId: 'w' },
    idempotencyKey: 'blocked-start',
  };
  await expect(
    createOperationRunner(options).request(request)
  ).rejects.toMatchObject({ outcome: 'rejected', preparation });
  const reopened = createOperationStore(name);
  expect(await reopened.get('blocked-start')).toMatchObject({
    status: 'rejected',
    preparation,
    bodyJson: '{"warehouseId":"w"}',
  });
  await expect(
    createOperationRunner({ ...options, store: reopened }).request(request)
  ).rejects.toMatchObject({ preparation });
  expect(sends).toBe(1);
  for (const scope of ['other-actor|server', 'actor|other-server'])
    await expect(
      createOperationRunner({
        ...options,
        store: reopened,
        getScope: async () => scope,
      }).request(request)
    ).rejects.toThrow('처리 여부를 먼저 확인');
  expect(sends).toBe(1);
});

it('wraps inbound shipment box writes with contract v2', async () => {
  const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
  const api: ApiClient = {
    request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
      sent.push({ path: o.path, body: o.body as Record<string, unknown> });
      return { boxId: 'b1', shipmentStatus: 'receiving' } as T;
    },
  };
  const store = createOperationStore(crypto.randomUUID());
  const begin = vi.spyOn(store, 'begin');
  const runner = createOperationRunner({
    api,
    store,
    getScope: async () => 'actor|server',
    wait: async () => {},
  });
  const paths = [
    '/inventory/inbound-shipments/s1/boxes/b1/receive',
    '/inventory/inbound-shipments/s1/boxes/b1/receive/cancel',
    '/inventory/inbound-shipments/s1/boxes',
  ];
  for (const [i, path] of paths.entries())
    await runner.request({
      method: 'POST',
      path,
      body: { label: 'L1' },
      idempotencyKey: `k${i}`,
    });
  expect(sent.map((s) => s.path)).toEqual(paths);
  sent.forEach((s, i) =>
    expect(s.body).toMatchObject({
      contractVersion: 2,
      idempotencyKey: `k${i}`,
    })
  );
  expect(begin.mock.calls.map((c) => c[0].resource)).toEqual([
    'inbound-shipment-box:b1',
    'inbound-shipment-box:b1',
    'inbound-shipment:s1',
  ]);
  // other shipment routes stay outside the durable ledger
  await runner.request({
    method: 'POST',
    path: '/inventory/inbound-shipments/s1/close',
    body: {},
  });
  expect(begin).toHaveBeenCalledTimes(3);
});

describe('출고 판정이 거절한 스캔', () => {
  const scan = (shipmentId: string, key: string) => ({
    method: 'POST',
    path: `/shipments/${shipmentId}/simple-outbound-scans`,
    body: { barcode: 'b', quantity: 1 },
    idempotencyKey: key,
  });
  const refuse = () => {
    throw new ConflictError(
      'Shipment is recovery_required',
      'SHIPMENT_NOT_DISPATCHABLE'
    );
  };

  it('미전송으로 남지 않고 다른 상자 스캔을 막지 않는다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    const sent: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async () => {
          sent.push('s1');
          return refuse();
        },
      },
    });

    const error = await runner.request(scan('s1', 'k1')).catch((e) => e);

    expect(error).toMatchObject({
      outcome: 'rejected',
      code: 'SHIPMENT_NOT_DISPATCHABLE',
    });
    expect(errorMessage(error, 'outbound')).toBe(
      '지금 출고할 수 없는 상자예요. 주문이 취소되거나 바뀌었을 수 있어요. 담은 상품은 그대로 두고 관리자에게 확인해 주세요.'
    );
    expect(sent).toHaveLength(1);
    expect(await store.get('k1')).toMatchObject({ status: 'rejected' });
    expect(await store.pending('a')).toEqual([]);
    await vi.waitFor(() => expect(runner.getSnapshot()).toEqual([]));
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
    await expect(
      store.begin({
        id: 'k2',
        scope: 'a',
        resource: '/shipments/s1',
        method: 'POST',
        path: '/shipments/s1/simple-outbound-scans',
        bodyJson: '{}',
        createdAt: Date.now(),
      })
    ).resolves.toMatchObject({ status: 'queued' });
  });

  it('예전에 결과 모름으로 남은 같은 거절은 처리 내역 확인으로 정리된다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    const input = {
      id: 'old',
      scope: 'a',
      resource: '/shipments/s1',
      method: 'POST',
      path: '/shipments/s1/simple-outbound-scans',
      bodyJson: JSON.stringify({ barcode: 'b', quantity: 1 }),
      createdAt: Date.now(),
    };
    await store.begin(input);
    await store.finish('old', 'sending');
    await store.finish(
      'old',
      'uncertain',
      undefined,
      'SHIPMENT_NOT_DISPATCHABLE'
    );
    const keys: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async (o) => {
          keys.push(o.idempotencyKey!);
          return refuse();
        },
      },
    });
    await runner.restore();
    // 박스에 묶인 결과 모름은 기기 전체를 막지 않고 확인할 일로 남는다
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
    expect(runner.getSnapshot().filter(isBoxCheck)).toHaveLength(1);

    await runner.retryPending();

    expect(keys).toEqual(['old']);
    expect(await store.get('old')).toMatchObject({
      status: 'rejected',
      errorCode: 'SHIPMENT_NOT_DISPATCHABLE',
    });
    expect(runner.getSnapshot()).toEqual([]);
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
  });
});

describe('출고 저장 경로에서 목록에 없는 코드로 거절된 작업', () => {
  const path = '/shipments/s1/simple-outbound-scans';
  const refuse = () => {
    throw new ConflictError(
      'Shipment cannot dispatch while a tote assignment is active',
      'SHIPMENT_TOTE_NOT_RELEASED',
      undefined,
      undefined,
      path
    );
  };

  it('거절로 끝나 미전송을 남기지 않고, 기다리던 화면도 거절과 문구를 받는다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: { request: async () => refuse() },
    });

    const error = await runner
      .request({
        method: 'POST',
        path,
        body: { barcode: 'b', quantity: 1 },
        idempotencyKey: 'k1',
      })
      .catch((e) => e);

    expect(error).toMatchObject({ outcome: 'rejected', notApplied: true });
    expect(errorMessage(error, 'outbound')).toBe(
      '바구니 배정이 남아 있어 출고하지 못했어요. 관리자에게 바구니 배정을 풀어 달라고 해 주세요.'
    );
    expect(await store.get('k1')).toMatchObject({
      status: 'rejected',
      errorCode: 'SHIPMENT_TOTE_NOT_RELEASED',
    });
    await vi.waitFor(() => expect(runner.getSnapshot()).toEqual([]));
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
  });

  it('같은 키로 다시 부르면 서버에 보내지 않고 같은 거절과 문구를 돌려준다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    let sent = 0;
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async () => {
          sent += 1;
          return refuse();
        },
      },
    });
    const scan = {
      method: 'POST',
      path,
      body: { barcode: 'b', quantity: 1 },
      idempotencyKey: 'k1',
    };
    await runner.request(scan).catch(() => {});

    const again = await runner.request(scan).catch((e) => e);

    expect(sent).toBe(1);
    expect(again).toMatchObject({ outcome: 'rejected', notApplied: true });
    expect(errorMessage(again, 'outbound')).toBe(
      '바구니 배정이 남아 있어 출고하지 못했어요. 관리자에게 바구니 배정을 풀어 달라고 해 주세요.'
    );
  });

  it('예전에 결과 모름으로 남은 같은 작업은 처리 내역 확인으로 정리된다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'a',
      resource: '/shipments/s1',
      method: 'POST',
      path,
      bodyJson: JSON.stringify({ barcode: 'b', quantity: 1 }),
      createdAt: Date.now(),
    });
    await store.finish('old', 'sending');
    await store.finish(
      'old',
      'uncertain',
      undefined,
      'SHIPMENT_TOTE_NOT_RELEASED'
    );
    const keys: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async (o) => {
          keys.push(o.idempotencyKey!);
          return refuse();
        },
      },
    });
    await runner.restore();
    // 박스에 묶인 결과 모름은 기기 전체를 막지 않고 확인할 일로 남는다
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
    expect(runner.getSnapshot().filter(isBoxCheck)).toHaveLength(1);

    await runner.retryPending();

    expect(keys).toEqual(['old']);
    expect(await store.get('old')).toMatchObject({ status: 'rejected' });
    expect(workStatus(runner.getSnapshot(), Date.now()).blocksWork).toBe(false);
  });
});

describe('고른 작업만 다시 확인', () => {
  it('확인할 일에서 고른 작업만 같은 키로 다시 보내고 끝난 기록을 돌려준다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    for (const id of ['box-a', 'box-b']) {
      await store.begin({
        id,
        scope: 'a',
        resource: `/shipments/${id}`,
        method: 'POST',
        path: `/shipments/${id}/simple-outbound-scans`,
        bodyJson: JSON.stringify({ barcode: 'b', quantity: 1 }),
        createdAt: Date.now(),
      });
      await store.finish(id, 'sending');
      await store.finish(id, 'uncertain');
    }
    const keys: string[] = [];
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async <T>(o: { idempotencyKey?: string }) => {
          keys.push(o.idempotencyKey!);
          return {
            shipmentId: 'x',
            status: 'in_progress',
            lines: [],
            workItemStatus: 'picking',
          } as T;
        },
      },
    });
    await runner.restore();
    const after = await runner.recheck(['box-a']);
    expect(keys).toEqual(['box-a']);
    expect(after.map((op) => [op.id, op.status])).toEqual([
      ['box-a', 'confirmed'],
    ]);
    expect((await store.get('box-b'))?.status).toBe('uncertain');
    expect(runner.getSnapshot().map((op) => op.id)).toEqual(['box-b']);
  });
});

describe('다시 보내 확정된 단순출고 스캔', () => {
  it('그 상자의 저장된 스캔에서 빠진다 — 상자를 다시 열 때 옛 응답을 재생하지 않는다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'lost',
      scope: 'a',
      resource: '/shipments/s1',
      method: 'POST',
      path: '/shipments/s1/simple-outbound-scans',
      bodyJson: JSON.stringify({ barcode: 'b', quantity: 1 }),
      createdAt: Date.now(),
    });
    await store.finish('lost', 'sending');
    await store.finish('lost', 'uncertain');
    await store.draft('a:scan:outbound:s1', () => [
      { id: 'lost', data: { barcode: 'b', quantity: 1 } },
      { id: 'next', data: { barcode: 'c', quantity: 1 } },
    ]);
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async <T>() =>
          ({
            shipmentId: 's1',
            status: 'in_progress',
            lines: [],
          }) as T,
      },
    });
    await runner.retryPending();
    expect((await store.get('lost'))?.status).toBe('confirmed');
    expect(await store.draft('a:scan:outbound:s1')).toEqual([
      { id: 'next', data: { barcode: 'c', quantity: 1 } },
    ]);
  });

  it('다시 보내는 중인 상자 작업도 확인할 일로 센다 — 확인하는 동안 기기를 막지 않는다', () => {
    const op = {
      id: 'x',
      scope: 'a',
      resource: '/shipments/s1',
      method: 'POST',
      path: '/shipments/s1/simple-outbound-scans',
      bodyJson: '{}',
      createdAt: Date.now(),
    };
    expect(isBoxCheck({ ...op, status: 'sending', attempts: 1 })).toBe(false);
    expect(isBoxCheck({ ...op, status: 'sending', attempts: 5 })).toBe(true);
    expect(
      workStatus([{ ...op, status: 'sending', attempts: 5 }], Date.now() + 5000)
        .blocksWork
    ).toBe(false);
  });
});

describe('관리자 화면에 남은 출고 저장 거절', () => {
  const path = '/shipments/s1/simple-outbound-scans';
  const notice =
    '바구니 배정이 남아 있어 출고하지 못했어요. 관리자 화면에 이 상자가 표시됐어요. 관리자를 불러 주세요.';
  const refuse = () => {
    throw new ConflictError(
      'Shipment cannot dispatch while a tote assignment is active',
      'SHIPMENT_TOTE_NOT_RELEASED',
      undefined,
      undefined,
      path,
      true
    );
  };

  it('남았다는 사실을 저장하고, 같은 키로 다시 불러도 같은 문구를 준다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    let sent = 0;
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: {
        request: async () => {
          sent += 1;
          return refuse();
        },
      },
    });
    const scan = {
      method: 'POST',
      path,
      body: { barcode: 'b', quantity: 1 },
      idempotencyKey: 'k1',
    };

    const first = await runner.request(scan).catch((e) => e);
    const again = await runner.request(scan).catch((e) => e);

    expect(sent).toBe(1);
    expect(await store.get('k1')).toMatchObject({
      status: 'rejected',
      rejectionRecorded: true,
    });
    expect(errorMessage(first, 'outbound')).toBe(notice);
    expect(errorMessage(again, 'outbound')).toBe(notice);
  });

  it('업데이트 전에 저장된 거절은 지금 문구로 보인다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'a',
      resource: '/shipments/s1',
      method: 'POST',
      path,
      bodyJson: JSON.stringify({ barcode: 'b', quantity: 1 }),
      createdAt: Date.now(),
    });
    await store.finish('old', 'sending');
    await store.finish(
      'old',
      'rejected',
      undefined,
      'SHIPMENT_TOTE_NOT_RELEASED',
      undefined,
      undefined,
      undefined,
      409
    );
    const runner = createOperationRunner({
      store,
      getScope: async () => 'a',
      wait: async () => {},
      api: { request: async () => refuse() },
    });

    const error = await runner
      .request({
        method: 'POST',
        path,
        body: { barcode: 'b', quantity: 1 },
        idempotencyKey: 'old',
      })
      .catch((e) => e);

    expect(errorMessage(error, 'outbound')).toBe(
      '바구니 배정이 남아 있어 출고하지 못했어요. 관리자에게 바구니 배정을 풀어 달라고 해 주세요.'
    );
  });
});

describe('인쇄대기 입고', () => {
  it('응답을 잃어도 기기 기록에 남아 같은 키·같은 본문으로 다시 보낸다', async () => {
    const sent: Array<Parameters<ApiClient['request']>[0]> = [];
    const result = { received: 1, lineIds: ['q1'] };
    const api: ApiClient = {
      request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
        sent.push(o);
        if (sent.length === 1) throw new TypeError('lost response');

        return result as T;
      },
    };
    const store = createOperationStore(crypto.randomUUID());
    const runner = createOperationRunner({
      api,
      store,
      getScope: async () => 'scope',
      wait: async () => {},
    });

    await expect(
      runner.request({
        method: 'POST',
        path: '/inventory/label-queue/receive',
        body: { ids: ['q4'], warehouseId: 'w-1', idempotencyKey: 'label' },
        idempotencyKey: 'label',
      })
    ).resolves.toEqual(result);
    expect(sent.map((o) => o.idempotencyKey)).toEqual(['label', 'label']);
    expect(sent[0].bodyJson).toBe(sent[1].bodyJson);
    expect(JSON.parse(sent[0].bodyJson!)).toMatchObject({
      contractVersion: 2,
      idempotencyKey: 'label',
    });
    expect((await store.get('label'))?.status).toBe('confirmed');
  });
});

it('선반을 싣지 않던 앱이 남긴 입고는 저장된 본문 그대로 같은 키로 다시 보낸다', async () => {
  const store = createOperationStore(crypto.randomUUID());
  const bodyJson = JSON.stringify({
    warehouseId: 'w',
    items: [{ skuId: 's', quantity: 2 }],
    contractVersion: 2,
    idempotencyKey: 'old-inbound',
  });
  await store.begin({
    id: 'old-inbound',
    scope: 'actor|server',
    resource: '/inbound/simple:w',
    path: '/inbound/simple',
    method: 'POST',
    bodyJson,
    createdAt: Date.now(),
  });
  await store.finish('old-inbound', 'uncertain');
  const sent: Array<Parameters<ApiClient['request']>[0]> = [];
  const runner = createOperationRunner({
    api: {
      request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
        sent.push(o);

        return {
          id: 'receipt',
          lines: [{ id: 'line', skuId: 's', quantity: 2 }],
        } as T;
      },
    },
    store,
    getScope: async () => 'actor|server',
    wait: async () => {},
  });

  await runner.restore();
  await runner.retryPending();

  expect(sent).toMatchObject([{ idempotencyKey: 'old-inbound', bodyJson }]);
  expect(await store.get('old-inbound')).toMatchObject({ status: 'confirmed' });
});

it('선반을 싣지 않던 앱이 남긴 인쇄대기 입고는 저장된 본문 그대로 같은 키로 다시 보낸다', async () => {
  const store = createOperationStore(crypto.randomUUID());
  const bodyJson = JSON.stringify({
    ids: ['q4'],
    warehouseId: 'w',
    expected: [{ id: 'q4', copies: 2 }],
    idempotencyKey: 'old-label',
    contractVersion: 2,
  });
  await store.begin({
    id: 'old-label',
    scope: 'actor|server',
    resource: '/inventory/label-queue/receive:w',
    path: '/inventory/label-queue/receive',
    method: 'POST',
    bodyJson,
    createdAt: Date.now(),
  });
  await store.finish('old-label', 'uncertain');
  const sent: Array<Parameters<ApiClient['request']>[0]> = [];
  const runner = createOperationRunner({
    api: {
      request: async <T>(o: Parameters<ApiClient['request']>[0]) => {
        sent.push(o);

        return { received: 1, lineIds: ['q1'] } as T;
      },
    },
    store,
    getScope: async () => 'actor|server',
    wait: async () => {},
  });

  await runner.restore();
  await runner.retryPending();

  expect(sent).toMatchObject([{ idempotencyKey: 'old-label', bodyJson }]);
  expect(await store.get('old-label')).toMatchObject({ status: 'confirmed' });
});

it('결과를 모르는 선반 변경은 그 상품만 막고, 같은 키와 본문으로 다시 보낸다', async () => {
  const store = createOperationStore(crypto.randomUUID());
  const sent: Array<{ id?: string; body?: string }> = [];
  let down = true;
  const runner = createOperationRunner({
    store,
    getScope: async () => 'a',
    wait: async () => {},
    api: {
      request: vi
        .fn()
        .mockImplementation(async (o: Parameters<ApiClient['request']>[0]) => {
          sent.push({ id: o.idempotencyKey, body: o.bodyJson });

          if (down && o.bodyJson?.includes('sku-1')) throw new Error('끊김');

          return { changed: true, movedQuantity: 0, toCode: 'Z-02-09' };
        }),
    },
  });
  const change = (skuId: string, idempotencyKey: string) =>
    runner.request({
      method: 'POST',
      path: '/movement/usual-shelf',
      body: { skuId, warehouseId: 'w-1', toLocationId: 'l', moves: [] },
      idempotencyKey,
    });
  const first = change('sku-1', 'k-1');
  await vi.waitFor(async () =>
    expect((await store.get('k-1'))?.status).toBe('uncertain')
  );

  await expect(change('sku-1', 'k-2')).rejects.toThrow(
    '처리 여부를 먼저 확인해 주세요.'
  );
  await expect(change('sku-2', 'k-3')).resolves.toMatchObject({
    toCode: 'Z-02-09',
  });

  await vi.waitFor(() =>
    expect(sent.filter((s) => s.id === 'k-1')).toHaveLength(4)
  );
  down = false;
  await runner.recheck(['k-1']);
  await expect(first).resolves.toMatchObject({ changed: true });

  const mine = sent.filter((s) => s.id === 'k-1');
  expect(new Set(mine.map((s) => s.body)).size).toBe(1);
  expect(JSON.parse(mine[0].body ?? '')).toMatchObject({
    contractVersion: 2,
    moves: [],
  });
});
