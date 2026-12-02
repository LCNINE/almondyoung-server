import { ConflictError } from '@app/shared';
import type { DbTx } from '../../inventory/schema/inventory.schema';
import { describeManualOrderConflict, manualOrderConflictError } from './manual-order-conflict';
import { loadDayRounds, type RoundRow } from './order-inputs.reader';

jest.mock('./order-inputs.reader', () => ({ loadDayRounds: jest.fn() }));

const BATCH_ID = '33333333-3333-4333-8333-333333333333';
const VENDOR_ID = '44444444-4444-4444-8444-444444444444';
const WORKER_ID = '55555555-5555-4555-8555-555555555555';

function fakeTx(lookups: unknown[][]): DbTx {
  const limit = jest.fn(() => Promise.resolve(lookups.shift() ?? []));
  const where = jest.fn(() => ({ limit }));
  const from = jest.fn(() => ({ where }));

  return { select: jest.fn(() => ({ from })) } as unknown as DbTx;
}

const round = (over: Partial<RoundRow>): RoundRow => ({
  kind: 'channel',
  at: new Date('2026-12-02T00:00:00.000Z'),
  vendorId: VENDOR_ID,
  vendorName: '판매처',
  orderCount: 1,
  amount: 0,
  fileName: null,
  totalCount: null,
  createdBy: null,
  batchId: null,
  channel: '3pl',
  ...over,
});

describe('describeManualOrderConflict', () => {
  it('엑셀로 넣은 주문은 그 차수를 만든 사람과 시각과 번호를 싣는다', async () => {
    const batchAt = new Date('2026-12-02T01:10:00.000Z');
    jest
      .mocked(loadDayRounds)
      .mockResolvedValue([
        round({ kind: 'channel', channel: 'naver', vendorId: null, at: new Date('2026-12-02T00:05:00.000Z') }),
        round({ kind: 'excel', batchId: BATCH_ID, createdBy: WORKER_ID, at: batchAt }),
      ]);
    const tx = fakeTx([[{ createdBy: WORKER_ID, createdByName: '김담당', createdAt: batchAt }], [{ name: '판매처' }]]);

    await expect(
      describeManualOrderConflict(tx, {
        channelOrderId: `${VENDOR_ID}:1001`,
        displayOrderNo: '1001',
        salesChannel: '3pl',
        manualVendorId: VENDOR_ID,
        manualInputBatchId: BATCH_ID,
        manualCreatedByName: null,
        createdAt: new Date('2026-12-02T01:11:00.000Z'),
      }),
    ).resolves.toEqual({
      orderNo: '1001',
      vendorName: '판매처',
      round: 2,
      createdByName: '김담당',
      createdAt: '2026-12-02T01:10:00.000Z',
    });
    expect(loadDayRounds).toHaveBeenCalledWith(tx, '2026-12-02');
  });

  it('개별 입력 주문은 같은 시간 묶음의 차수를 쓰고 주문에 남은 이름을 싣는다', async () => {
    const createdAt = new Date('2026-12-02T03:40:00.000Z');
    jest
      .mocked(loadDayRounds)
      .mockResolvedValue([round({ kind: 'direct', vendorId: null, at: new Date('2026-12-02T03:05:00.000Z') })]);

    await expect(
      describeManualOrderConflict(fakeTx([]), {
        channelOrderId: 'SO-20261202-AB12CD',
        displayOrderNo: null,
        salesChannel: '3pl',
        manualVendorId: null,
        manualInputBatchId: null,
        manualCreatedByName: '박담당',
        createdAt,
      }),
    ).resolves.toEqual({
      orderNo: 'SO-20261202-AB12CD',
      vendorName: null,
      round: 1,
      createdByName: '박담당',
      createdAt: '2026-12-02T03:40:00.000Z',
    });
  });
});

describe('manualOrderConflictError', () => {
  it('먼저 넣은 주문을 details 에 싣는다', async () => {
    const conflict = {
      orderNo: '1001',
      vendorName: '판매처',
      round: 2,
      createdByName: '김담당',
      createdAt: 'x',
    };
    const error = await manualOrderConflictError('1001', () => Promise.resolve(conflict));

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.details).toEqual({ manualOrderConflict: conflict });
  });

  it('상세 조회가 실패해도 같은 메시지의 ConflictError 이고 상세만 빠진다', async () => {
    const plain = await manualOrderConflictError('1001', () => Promise.resolve(null));
    const failed = await manualOrderConflictError('1001', () => Promise.reject(new Error('db down')));

    expect(failed).toBeInstanceOf(ConflictError);
    expect(failed.message).toBe(plain.message);
    expect(failed.details).toBeUndefined();
  });

  it('저장된 표시 이름이 이메일이면 충돌 상세에서 익명 처리한다', async () => {
    jest.mocked(loadDayRounds).mockResolvedValue([]);
    const tx = fakeTx([
      [{ createdByName: 'worker@example.invalid', createdAt: new Date('2026-12-02T01:10:00.000Z') }],
      [],
    ]);

    const conflict = await describeManualOrderConflict(tx, {
      channelOrderId: '1001',
      displayOrderNo: null,
      salesChannel: '3pl',
      manualVendorId: null,
      manualInputBatchId: BATCH_ID,
      manualCreatedByName: null,
      createdAt: new Date('2026-12-02T01:10:00.000Z'),
    });

    expect(conflict.createdByName).toBeNull();
    expect(conflict).not.toHaveProperty('createdBy');
  });
});
