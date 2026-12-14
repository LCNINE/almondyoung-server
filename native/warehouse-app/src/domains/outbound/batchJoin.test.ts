import { describe, expect, it } from 'vitest';
import { ConflictError, type ApiClient } from '../../core/data/httpClient';
import { joinBoxIntoBatch, type JoinCandidate } from './batchJoin';

const candidate = (over: Partial<JoinCandidate> = {}): JoinCandidate => ({
  shipmentId: 's-1',
  shipmentStatus: 'planned',
  manifestVersion: 3,
  orderNos: ['3900'],
  recipientMasked: '홍**',
  totalQty: 2,
  lines: [{ skuCode: 'K', skuName: '볼펜', qty: 2 }],
  waybill: null,
  issue: null,
  waybillIssue: null,
  ...over,
});

function fakeApi(
  handler: (o: { method?: string; path: string; body?: unknown }) => unknown
) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const api: ApiClient = {
    request: (async (o: { method?: string; path: string; body?: unknown }) => {
      calls.push({ method: o.method ?? 'GET', path: o.path, body: o.body });
      return handler(o);
    }) as ApiClient['request'],
  };
  return { api, calls };
}
const label = {
  waybillId: 'w',
  format: 'zpl',
  data: 'ZPL',
  fingerprint: 'fp',
  revision: 1,
  trackingNo: '452716978431',
  pages: 1,
};

describe('joinBoxIntoBatch', () => {
  it('송장이 없으면 HANJIN 으로 발급 → 합류 → 출력·출력 확인', async () => {
    const printed: string[] = [];
    const { api, calls } = fakeApi((o) => {
      if (o.path === '/shipments/s-1/waybills')
        return {
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          trackingNo: '452716978431',
        };
      if (o.path.endsWith('/waybill/label')) return label;
      return {};
    });
    const outcome = await joinBoxIntoBatch(
      {
        api,
        print: async (_t, data) => void printed.push(data),
        printer: 'ZD',
        newKey: () => 'k',
      },
      'b-1',
      candidate()
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /shipments/s-1/waybills',
      'POST /outbound-batches/b-1/shipments/s-1',
      'GET /shipments/s-1/waybill/label',
      'POST /shipments/s-1/waybill/label-prints',
    ]);
    expect(calls[0].body).toEqual({
      carrier: 'HANJIN',
      expectedManifestVersion: 3,
    });
    expect(printed).toEqual(['ZPL']);
    expect(outcome).toMatchObject({
      kind: 'joined',
      print: 'printed',
      shipmentId: 's-1',
    });
  });

  it('발급이 registered 가 아니면 합류하지 않는다', async () => {
    const { api, calls } = fakeApi(() => ({
      status: 'pending',
      source: 'carrier',
      carrier: 'HANJIN',
      trackingNo: null,
    }));
    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate()
    );
    expect(outcome.kind).toBe('blocked');
    expect(calls).toHaveLength(1);
  });

  it('후보에 막는 사유가 있으면 아무 요청도 보내지 않는다', async () => {
    const { api, calls } = fakeApi(() => ({}));
    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({ issue: 'SHIPMENT_ACTIVE_WORK_ITEM' })
    );
    expect(outcome).toEqual({
      kind: 'blocked',
      message: '이미 다른 배치에 들어 있는 상자예요.',
    });
    expect(calls).toEqual([]);
  });

  it('이미 이 배치에 들어 있으면(응답을 잃은 재시도) 발급·합류 없이 출력만 한다', async () => {
    const printed: string[] = [];
    const { api, calls } = fakeApi((o) =>
      o.path.endsWith('/waybill/label') ? label : {}
    );
    const outcome = await joinBoxIntoBatch(
      {
        api,
        print: async (_t, data) => void printed.push(data),
        printer: 'ZD',
        newKey: () => 'k',
      },
      'b-1',
      candidate({
        issue: 'ALREADY_IN_THIS_BATCH',
        waybill: {
          id: 'w',
          trackingNo: '452716978431',
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          printable: true,
        },
      })
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /shipments/s-1/waybill/label',
      'POST /shipments/s-1/waybill/label-prints',
    ]);
    expect(
      calls.filter(
        (c) =>
          c.path.startsWith('/outbound-batches/') ||
          c.path.endsWith('/waybills')
      )
    ).toEqual([]);
    expect(printed).toEqual(['ZPL']);
    expect(outcome).toEqual({
      kind: 'joined',
      shipmentId: 's-1',
      print: 'printed',
      message:
        '이미 이 배치에 들어 있어요. 송장을 출력했어요 (452716978431). 이 송장으로 작업하세요.',
    });
  });

  it('이미 이 배치에 들어 있고 프린터가 없거나 수기 송장이면 요청 없이 같은 안내를 한다', async () => {
    const { api, calls } = fakeApi(() => ({}));
    const hanjin = {
      id: 'w',
      trackingNo: '1',
      status: 'registered',
      source: 'carrier',
      carrier: 'HANJIN',
      printable: true,
    };
    const noPrinter = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: null, newKey: () => 'k' },
      'b-1',
      candidate({ issue: 'ALREADY_IN_THIS_BATCH', waybill: hanjin })
    );
    const external = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({
        issue: 'ALREADY_IN_THIS_BATCH',
        waybill: { ...hanjin, source: 'manual', printable: false },
      })
    );
    expect(noPrinter).toMatchObject({
      kind: 'joined',
      print: 'no_printer',
      message: expect.stringMatching(/^이미 이 배치에 들어 있어요\./),
    });
    expect(external).toMatchObject({
      kind: 'joined',
      print: 'external',
      message: expect.stringMatching(/^이미 이 배치에 들어 있어요\./),
    });
    expect(calls).toEqual([]);
  });

  it('이미 이 배치에 들어 있는데 출력이 실패하면 failed 로 다시 출력을 안내한다', async () => {
    const { api } = fakeApi((o) =>
      o.path.endsWith('/waybill/label') ? label : {}
    );
    const outcome = await joinBoxIntoBatch(
      {
        api,
        print: async () => {
          throw new Error('offline');
        },
        printer: 'ZD',
        newKey: () => 'k',
      },
      'b-1',
      candidate({
        issue: 'ALREADY_IN_THIS_BATCH',
        waybill: {
          id: 'w',
          trackingNo: '1',
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          printable: true,
        },
      })
    );
    expect(outcome).toMatchObject({
      kind: 'joined',
      print: 'failed',
      message: expect.stringMatching(
        /^이미 이 배치에 들어 있어요\. 송장 출력은 실패했어요/
      ),
    });
  });

  it('합류가 막히면 사유별 묶음을 돌려준다', async () => {
    const { api } = fakeApi((o) => {
      if (o.path.startsWith('/outbound-batches/')) {
        throw new ConflictError('m', 'BATCH_JOIN_BLOCKED', undefined, [
          {
            shipmentId: 's-1',
            reason: 'STOCK_SHORT',
            shipmentLineId: 'l',
            skuId: 'k',
            requiredQty: 2,
            shortQty: 1,
            detail: null,
            trackingNo: null,
            skuCode: 'K',
            skuName: '볼펜',
          },
        ]);
      }
      return {};
    });
    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({
        waybill: {
          id: 'w',
          trackingNo: '1',
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          printable: true,
        },
      })
    );
    expect(outcome).toMatchObject({
      kind: 'join_blocked',
      groups: [{ reason: 'STOCK_SHORT' }],
    });
  });

  it('다른 곳에서 먼저 송장을 만들었으면(WAYBILL_ACTIVE_EXISTS) 합류하지 않고 다시 찍기를 안내한다', async () => {
    const { api, calls } = fakeApi((o) => {
      if (o.path === '/shipments/s-1/waybills') {
        throw new ConflictError('WAYBILL_ACTIVE_EXISTS: s-1', 'CONFLICT');
      }

      return {};
    });

    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate()
    );

    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '다른 곳에서 이 상자의 송장을 먼저 만들었어요. 주문번호나 송장을 다시 찍으면 그 송장으로 넣어요.',
    });
    expect(calls.map((c) => c.path)).toEqual(['/shipments/s-1/waybills']);
  });

  it('보류된 상자는 후보 단계에서 요청 없이 보류 확인을 안내한다', async () => {
    const { api, calls } = fakeApi(() => ({}));

    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({ issue: 'SHIPMENT_STOCK_HOLD' })
    );

    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '출고 보류나 배정 제외가 걸린 상자예요. 관리자 화면에서 보류를 풀어야 넣을 수 있어요.',
    });
    expect(calls).toEqual([]);
  });

  it('셀메이트가 내보내는 주문의 상자는 후보 단계에서 요청 없이 두고 넘어가라고 안내한다', async () => {
    const { api, calls } = fakeApi(() => ({}));

    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({ issue: 'SHIPMENT_HANDED_OVER_TO_SELLMATE' })
    );

    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '셀메이트가 내보내는 주문의 상자예요. 이 상자는 두고 다음으로 넘어가 주세요.',
    });
    expect(calls).toEqual([]);
  });

  it('후보를 받은 뒤 보류가 걸려 합류가 거절되면 같은 보류 안내를 한다', async () => {
    const { api } = fakeApi((o) => {
      if (o.path.startsWith('/outbound-batches/')) {
        throw new ConflictError(
          'Shipment s-1 is on shipping hold',
          'SHIPMENT_STOCK_HOLD'
        );
      }

      return {};
    });

    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({
        waybill: {
          id: 'w',
          trackingNo: '1',
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          printable: true,
        },
      })
    );

    expect(outcome).toEqual({
      kind: 'blocked',
      message:
        '출고 보류나 배정 제외가 걸린 상자예요. 관리자 화면에서 보류를 풀어야 넣을 수 있어요.',
    });
  });

  it('수기 송장이면 합류하고 출력하지 않는다', async () => {
    const { api, calls } = fakeApi(() => ({}));
    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: 'ZD', newKey: () => 'k' },
      'b-1',
      candidate({
        waybill: {
          id: 'w',
          trackingNo: '1',
          status: 'registered',
          source: 'manual',
          carrier: 'HANJIN',
          printable: false,
        },
      })
    );
    expect(outcome).toMatchObject({ kind: 'joined', print: 'external' });
    expect(calls.map((c) => c.path)).toEqual([
      '/outbound-batches/b-1/shipments/s-1',
    ]);
  });

  it('프린터가 없으면 합류만 하고 «프린터 있는 자리에서» 를 안내한다', async () => {
    const { api } = fakeApi(() => ({}));
    const outcome = await joinBoxIntoBatch(
      { api, print: async () => {}, printer: null, newKey: () => 'k' },
      'b-1',
      candidate({
        waybill: {
          id: 'w',
          trackingNo: '1',
          status: 'registered',
          source: 'carrier',
          carrier: 'HANJIN',
          printable: true,
        },
      })
    );
    expect(outcome).toMatchObject({ kind: 'joined', print: 'no_printer' });
  });
});

it('드라이버 프린터면 합류 뒤 그림을 받아 보낸다', async () => {
  const printed: string[] = [];
  const { api, calls } = fakeApi((o) => {
    if (o.path === '/shipments/s-1/waybills')
      return {
        status: 'registered',
        source: 'carrier',
        carrier: 'HANJIN',
        trackingNo: '4527',
      };
    if (o.path.includes('/waybill/label?'))
      return { ...label, format: 'bmp', data: 'Qk0=' };
    return {};
  });
  await joinBoxIntoBatch(
    {
      api,
      print: async (target, data) => void printed.push(`${target} ${data}`),
      printer: 'driver://XP',
      newKey: () => 'k',
    },
    'b-1',
    candidate()
  );
  expect(calls.map((c) => c.path)).toContain(
    '/shipments/s-1/waybill/label?format=bmp'
  );
  expect(printed).toEqual(['driver://XP Qk0=']);
});
