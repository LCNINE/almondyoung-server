import { describe, expect, it, vi } from 'vitest';
import { ApiError, ConflictError } from '../../core/data/httpClient';
import type { ApiClient } from '../../core/data/httpClient';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import {
  LabelFormatError,
  PrinterError,
} from '../../core/hardware/print/labelPrinter';
import {
  EmptyLabelError,
  LabelConfirmError,
  confirmLabelPrinted,
  fetchBatchLabelStates,
  fetchBatchWorkItems,
  fetchWaybillLabel,
  labelErrorMessage,
  printOneLabel,
  printableShipmentIds,
  readBatchPrintedAt,
  reprintTargets,
  runBatchLabelPrint,
  waybillConflictCode,
  writeBatchPrintedAt,
  type LabelState,
  type WaybillLabel,
} from './waybillLabel';

// core 가 실제로 내는 메시지 모양(waybill.manager.ts · waybill-label.manager.ts). 접두어가 계약이다.
const NOT_DISPATCHABLE = new ConflictError(
  'WAYBILL_NOT_DISPATCHABLE: shipment s1 needs one registered waybill',
  'CONFLICT'
);
const STALE = new ConflictError(
  'WAYBILL_STALE: waybill w1 manifest/recipient changed between guard and assembly',
  'CONFLICT'
);
const UNAVAILABLE = new ConflictError(
  'WAYBILL_LABEL_UNAVAILABLE: manual waybill w1 has no carrier label data',
  'CONFLICT'
);

const label = (shipmentId: string): WaybillLabel => ({
  waybillId: `w-${shipmentId}`,
  trackingNo: `T-${shipmentId}`,
  format: 'zpl',
  data: `^XA${shipmentId}^XZ`,
  fingerprint: 'f'.repeat(64),
  revision: 1,
});

describe('API 호출', () => {
  it('라벨과 work-items 경로', async () => {
    const paths: string[] = [];
    const api: ApiClient = {
      request: (async (o: { path: string }) => {
        paths.push(o.path);
        return o.path.includes('/label') ? label('s1') : [];
      }) as unknown as ApiClient['request'],
    };
    await fetchWaybillLabel(api, 's1', 'spooler://XP');
    await fetchWaybillLabel(api, 's1', 'tcp://10.0.0.5');
    await fetchWaybillLabel(api, 's1', 'driver://XP');
    await fetchBatchWorkItems(api, 'b1');
    expect(paths).toEqual([
      '/shipments/s1/waybill/label',
      '/shipments/s1/waybill/label',
      '/shipments/s1/waybill/label?format=bmp',
      '/outbound-batches/b1/work-items',
    ]);
  });

  it('completed·excluded 는 인쇄 대상에서 빼고 순서를 유지한다', () => {
    expect(
      printableShipmentIds([
        { id: '1', shipmentId: 'a', status: 'queued' },
        { id: '2', shipmentId: 'b', status: 'completed' },
        { id: '3', shipmentId: 'c', status: 'packing' },
        { id: '4', shipmentId: 'd', status: 'excluded' },
        { id: '5', shipmentId: 'e', status: 'short_pick_recovery' },
      ])
    ).toEqual(['a', 'c', 'e']);
  });
});

describe('409 접두어와 현장 문구', () => {
  it('core 메시지의 접두어를 뽑는다', () => {
    expect(waybillConflictCode(STALE)).toBe('WAYBILL_STALE');
    expect(
      waybillConflictCode(new ConflictError('version conflict'))
    ).toBeUndefined();
    expect(waybillConflictCode(new Error('WAYBILL_STALE: x'))).toBeUndefined();
  });

  it.each([
    [
      NOT_DISPATCHABLE,
      '한진 등록이 끝나지 않은 송장이에요. 관리자에게 운송장 발급 상태를 확인해 달라고 해 주세요.',
    ],
    [
      STALE,
      '주문(주소·상품)이 바뀌어 이 송장은 쓸 수 없어요. 관리자에게 재발급을 요청해 주세요.',
    ],
    [
      UNAVAILABLE,
      '이 송장은 앱에서 인쇄할 수 없어요(수기 등록 또는 한진 외 택배사).',
    ],
    [
      new ConflictError('WAYBILL_SOMETHING_NEW: x', 'CONFLICT'),
      '송장 상태가 바뀌었어요. 관리자에게 문의해 주세요.',
    ],
    [
      new ConflictError('no prefix at all', 'CONFLICT'),
      '송장 상태가 바뀌었어요. 관리자에게 문의해 주세요.',
    ],
    [
      new ApiError('GET /shipments/s1/waybill/label → 404', 404, 'NOT_FOUND'),
      '출고 정보를 찾을 수 없어요.',
    ],
    [
      new Error('GET /shipments/s1/waybill/label → 404'),
      '출고 정보를 찾을 수 없어요.',
    ],
    [
      new ApiError('GET /x → 500', 500, 'INTERNAL_SERVER_ERROR'),
      '송장을 만들지 못했어요(서버 문제). 관리자에게 알려 주세요.',
    ],
    [
      new EmptyLabelError('empty'),
      '송장을 만들지 못했어요(서버 문제). 관리자에게 알려 주세요.',
    ],
    [
      new PrinterError('OpenPrinterW failed'),
      '프린터로 보내지 못했어요. 전원·연결과 설정의 프린터 이름을 확인해 주세요.',
    ],
    [new Error('GET /x → 401'), '로그인이 만료됐어요. 다시 로그인해 주세요.'],
    [
      new ApiError('GET /x → 403', 403, 'FORBIDDEN'),
      '이 작업을 할 권한이 없어요. 관리자에게 확인해 주세요.',
    ],
    // httpClient 의 15초 타임아웃(abort)·연결 실패는 상태 코드가 없다.
    [
      new DOMException('The operation was aborted.', 'AbortError'),
      '서버에 연결하지 못했어요. 네트워크를 확인해 주세요.',
    ],
    [
      new TypeError('Failed to fetch'),
      '서버에 연결하지 못했어요. 네트워크를 확인해 주세요.',
    ],
  ])('%s → 문구', (error, expected) => {
    expect(labelErrorMessage(error)).toBe(expected);
  });
});

describe('printOneLabel', () => {
  it('받은 data 를 그대로 target 으로 보낸다 (format 은 보지 않는다)', async () => {
    const print = vi.fn(async () => {});
    const got = await printOneLabel(
      {
        fetchLabel: async () => ({ ...label('s1'), format: 'tspl' }),
        print,
        confirm: async () => {},
        target: 'spooler://XP',
      },
      's1'
    );
    expect(print).toHaveBeenCalledWith('spooler://XP', '^XAs1^XZ');
    expect(got.trackingNo).toBe('T-s1');
  });

  it('빈 data 는 프린터로 보내지 않고 EmptyLabelError', async () => {
    const print = vi.fn(async () => {});
    await expect(
      printOneLabel(
        {
          fetchLabel: async () => ({ ...label('s1'), data: '' }),
          print,
          confirm: async () => {},
          target: 't',
        },
        's1'
      )
    ).rejects.toBeInstanceOf(EmptyLabelError);
    expect(print).not.toHaveBeenCalled();
  });
});

describe('runBatchLabelPrint', () => {
  it('전부 성공하면 순서대로 찍고 진행을 건마다 알린다', async () => {
    const printed: string[] = [];
    const progress: Array<[number, number]> = [];
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 't',
      fetchLabel: async (id) => label(id),
      confirm: async () => {},
      print: async (_t, text) => {
        printed.push(text);
      },
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(printed).toEqual(['^XAa^XZ', '^XAb^XZ', '^XAc^XZ']);
    expect(result).toEqual({
      printed: ['a', 'b', 'c'],
      skipped: [],
      notAttempted: [],
      sheets: 3,
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('품목이 4줄을 넘는 송장은 여러 장 — pages 를 합쳐 sheets 로, pages 없는 옛 core 응답은 1장', async () => {
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 't',
      fetchLabel: async (id) =>
        id === 'a'
          ? { ...label(id), pages: 3 }
          : id === 'b'
            ? { ...label(id), pages: 1 }
            : label(id),
      print: async () => {},
      confirm: async () => {},
    });
    expect(result.printed).toEqual(['a', 'b', 'c']);
    expect(result.sheets).toBe(5);
  });

  it('API 거절은 그 건만 건너뛰고 계속한다', async () => {
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 't',
      fetchLabel: async (id) => {
        if (id === 'b') throw STALE;
        return label(id);
      },
      print: async () => {},
      confirm: async () => {},
    });
    expect(result.printed).toEqual(['a', 'c']);
    expect(result.skipped).toEqual([
      {
        shipmentId: 'b',
        message:
          '주문(주소·상품)이 바뀌어 이 송장은 쓸 수 없어요. 관리자에게 재발급을 요청해 주세요.',
      },
    ]);
    expect(result.notAttempted).toEqual([]);
  });

  it('빈 라벨은 프린터 오류로 오인하지 않고 그 건만 건너뛴다', async () => {
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b'],
      target: 't',
      fetchLabel: async (id) =>
        id === 'a' ? { ...label(id), data: '' } : label(id),
      print: async () => {},
      confirm: async () => {},
    });
    expect(result.printed).toEqual(['b']);
    expect(result.skipped.map((s) => s.shipmentId)).toEqual(['a']);
    expect(result.printerError).toBeUndefined();
  });

  it('프린터 실패면 즉시 멈추고 그 건부터 나머지를 notAttempted 로 둔다', async () => {
    const fetched: string[] = [];
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c', 'd'],
      target: 't',
      fetchLabel: async (id) => {
        fetched.push(id);
        return label(id);
      },
      confirm: async () => {},
      print: async (_t, text) => {
        if (text === '^XAb^XZ') throw new PrinterError('OpenPrinterW failed');
      },
    });
    expect(result.printed).toEqual(['a']);
    expect(result.notAttempted).toEqual(['b', 'c', 'd']);
    expect(result.printerError).toBe('OpenPrinterW failed');
    expect(fetched).toEqual(['a', 'b', 'c']);
  });

  it('중지하면 그 건부터 나머지를 notAttempted 로 두고 프린터 오류 없이 끝난다', async () => {
    const fetched: string[] = [];
    const printed: string[] = [];
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 't',
      fetchLabel: async (id) => {
        fetched.push(id);
        return label(id);
      },
      confirm: async () => {},
      print: async (_t, text) => {
        printed.push(text);
      },
      shouldStop: () => printed.length >= 1,
    });
    expect(result).toEqual({
      printed: ['a'],
      skipped: [],
      notAttempted: ['b', 'c'],
      sheets: 1,
    });
    expect(fetched).toEqual(['a', 'b']);
  });

  it('동시에 두 건을 부르지 않는다', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 't',
      fetchLabel: async (id) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        return label(id);
      },
      print: async () => {},
      confirm: async () => {},
    });
    expect(maxInFlight).toBe(1);
  });

  it('앞 건을 찍는 동안 다음 건을 받아 둔다', async () => {
    const order: string[] = [];
    await runBatchLabelPrint({
      shipmentIds: ['a', 'b'],
      target: 't',
      fetchLabel: async (id) => {
        order.push(`fetch:${id}`);
        return label(id);
      },
      print: async (_t, text) => {
        await new Promise((r) => setTimeout(r, 1));
        order.push(`print:${text}`);
      },
      confirm: async () => {},
    });
    expect(order).toEqual([
      'fetch:a',
      'fetch:b',
      'print:^XAa^XZ',
      'print:^XAb^XZ',
    ]);
  });
});

describe('printOneLabel — 출력 확인', () => {
  const fl = {
    waybillId: 'w',
    trackingNo: 't',
    format: 'zpl',
    data: '^XA^XZ',
    pages: 1,
    fingerprint: 'f'.repeat(64),
    revision: 2,
  };

  it('프린터 전송이 성공한 뒤에만 그 지문으로 확인한다', async () => {
    const order: string[] = [];
    await printOneLabel(
      {
        fetchLabel: async () => fl,
        print: async () => void order.push('print'),
        confirm: async (_id, fp) =>
          void order.push(`confirm:${fp.slice(0, 2)}`),
        target: 'p',
      },
      's1'
    );
    expect(order).toEqual(['print', 'confirm:ff']);
  });

  it('프린터가 실패하면 확인하지 않는다', async () => {
    const confirm = vi.fn();
    await expect(
      printOneLabel(
        {
          fetchLabel: async () => fl,
          print: async () => {
            throw new PrinterError('x');
          },
          confirm,
          target: 'p',
        },
        's1'
      )
    ).rejects.toBeInstanceOf(PrinterError);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('확인이 실패하면 LabelConfirmError(쪽 수 포함) — 종이는 이미 나왔다', async () => {
    const error = await printOneLabel(
      {
        fetchLabel: async () => fl,
        print: async () => {},
        confirm: async () => {
          throw new ConflictError('LABEL_CONTENT_CHANGED: x', 'CONFLICT');
        },
        target: 'p',
      },
      's1'
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LabelConfirmError);
    expect((error as LabelConfirmError).pages).toBe(1);
  });
});

describe('labelErrorMessage — 확인 실패', () => {
  it.each([
    [
      new LabelConfirmError(
        1,
        new ConflictError('LABEL_CONTENT_CHANGED: x', 'CONFLICT')
      ),
      '인쇄하는 사이 송장 내용이 바뀌었어요. 방금 나온 송장은 버리고 다시 인쇄해 주세요.',
    ],
    [
      new LabelConfirmError(1, new Error('network')),
      '송장은 나왔지만 출력 확인을 저장하지 못했어요. 다시 인쇄해 주세요.',
    ],
    [
      new ConflictError('WAYBILL_LABEL_NOT_ALLOCATED: x', 'CONFLICT'),
      '작업이 시작되지 않은 상자예요. 배치 화면에서 「작업 시작」을 먼저 눌러 주세요.',
    ],
  ])('%#', (error, expected) =>
    expect(labelErrorMessage(error)).toBe(expected)
  );
});

describe('runBatchLabelPrint — 확인 실패는 건너뛰되 장수는 센다', () => {
  it('확인 실패 건은 skipped 이고 sheets 에 들어간다', async () => {
    const result = await runBatchLabelPrint({
      shipmentIds: ['s1'],
      fetchLabel: async () => ({
        waybillId: 'w',
        trackingNo: 't',
        format: 'zpl',
        data: 'x',
        pages: 2,
        fingerprint: 'f'.repeat(64),
        revision: 1,
      }),
      print: async () => {},
      confirm: async () => {
        throw new Error('network');
      },
      target: 'p',
    });
    expect(result.skipped.map((s) => s.shipmentId)).toEqual(['s1']);
    expect(result.sheets).toBe(2);
  });
});

describe('reprintTargets · API', () => {
  it('never_printed·reprint_required 만', () => {
    const s = (shipmentId: string, state: LabelState) => ({
      shipmentId,
      workItemId: `w-${shipmentId}`,
      state,
      changes: [],
      issue: null,
    });
    expect(
      reprintTargets([
        s('a', 'current'),
        s('b', 'never_printed'),
        s('c', 'reprint_required'),
        s('d', 'external'),
        s('e', 'unavailable'),
      ])
    ).toEqual(['b', 'c']);
  });

  it('확인·상태 조회 경로', async () => {
    const calls: unknown[] = [];
    const api = {
      request: (async (o: unknown) =>
        void calls.push(o)) as unknown as ApiClient['request'],
    } as ApiClient;
    await confirmLabelPrinted(api, 's1', 'fp');
    await fetchBatchLabelStates(api, 'b1');
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/shipments/s1/waybill/label-prints',
        body: { fingerprint: 'fp' },
      },
      { path: '/outbound-batches/b1/waybill-label-states' },
    ]);
  });
});

describe('배치 인쇄 기록', () => {
  it('배치별로 이 기기의 마지막 인쇄 시각을 저장한다', () => {
    const prefs = createMemoryPrefs();
    expect(readBatchPrintedAt(prefs, 'b1')).toBeNull();
    writeBatchPrintedAt(prefs, 'b1', '2026-09-27T00:12:00.000Z');
    expect(readBatchPrintedAt(prefs, 'b1')).toBe('2026-09-27T00:12:00.000Z');
    expect(prefs.get('almondwms.labelPrinter.batch.b1')).toBe(
      '2026-09-27T00:12:00.000Z'
    );
    expect(readBatchPrintedAt(prefs, 'b2')).toBeNull();
  });
});

describe('드라이버 인쇄의 형식 확인', () => {
  const image = (id: string): WaybillLabel => ({
    ...label(id),
    format: 'bmp',
    data: btoa('BM'),
  });

  it('driver 대상이 그림을 받으면 그대로 보내고 출력 확인을 남긴다', async () => {
    const print = vi.fn(async () => {});
    const confirm = vi.fn(async () => {});
    await printOneLabel(
      {
        fetchLabel: async () => image('s1'),
        print,
        confirm,
        target: 'driver://XP',
      },
      's1'
    );
    expect(print).toHaveBeenCalledWith('driver://XP', btoa('BM'));
    expect(confirm).toHaveBeenCalledWith('s1', 'f'.repeat(64));
  });

  it.each([
    ['driver 대상에 ZPL 이 오면', 'driver://XP', label('s1')],
    ['spooler 대상에 그림이 오면', 'spooler://XP', image('s1')],
  ])('%s 찍지도 확인하지도 않는다', async (_name, target, got) => {
    const print = vi.fn(async () => {});
    const confirm = vi.fn(async () => {});
    await expect(
      printOneLabel(
        { fetchLabel: async () => got, print, confirm, target },
        's1'
      )
    ).rejects.toBeInstanceOf(LabelFormatError);
    expect(print).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('배치는 첫 건에서 멈추고 나머지를 안 뽑은 것으로 남긴다', async () => {
    const print = vi.fn(async () => {});
    const result = await runBatchLabelPrint({
      shipmentIds: ['a', 'b', 'c'],
      target: 'driver://XP',
      fetchLabel: async (id) => label(id),
      confirm: async () => {},
      print,
    });
    expect(result.printerError).toBe('label format mismatch');
    expect(result.notAttempted).toEqual(['a', 'b', 'c']);
    expect(print).not.toHaveBeenCalled();
  });

  it.each([
    [
      new LabelFormatError(),
      '서버가 아직 드라이버 인쇄를 지원하지 않아요. 관리자에게 알려 주세요.',
    ],
    [
      new PrinterError(
        'printer resolution mismatch: printer 300dpi, label 203dpi'
      ),
      '이 프린터 해상도에서는 드라이버 인쇄를 쓸 수 없어요. 설정에서 지금 방식(ZPL)으로 바꾸거나 관리자에게 알려 주세요.',
    ],
    [
      new PrinterError('printer paper too small: 800x400, label 800x984'),
      '드라이버의 용지가 송장보다 작아요. 프린터 기본 설정에서 용지 크기를 확인해 주세요.',
    ],
  ])('프린터 전원 문제로 안내하지 않는다', (error, text) => {
    expect(labelErrorMessage(error)).toBe(text);
  });
});
