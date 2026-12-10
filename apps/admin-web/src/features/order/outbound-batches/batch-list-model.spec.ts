import type { OutboundBatchV2ListItem } from '@/lib/types/dto/fulfillment';
import {
  BATCH_PERIODS,
  batchProgress,
  batchTabOf,
  isEmptyBatch,
  periodRange,
  stalledDays,
} from './batch-list-model';

const item = (
  over: Partial<OutboundBatchV2ListItem> = {}
): OutboundBatchV2ListItem => ({
  id: 'b-1',
  batchNumber: 'OB-1',
  name: '배치',
  warehouseId: 'w-1',
  status: 'picking',
  pickingMethod: 'individual',
  cartCapacity: null,
  totalItems: 0,
  totalQty: 0,
  scheduledPickingAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  ...over,
});

describe('batchTabOf', () => {
  it('puts created batches in the waiting tab and picking in the open tab', () => {
    expect(batchTabOf('created')).toBe('waiting');
    expect(batchTabOf('picking')).toBe('open');
    expect(batchTabOf('completed')).toBe('completed');
    expect(batchTabOf('canceled')).toBe('canceled');
  });
});

describe('batchProgress', () => {
  it('groups box counts by the stage the list shows', () => {
    expect(
      batchProgress(
        item({
          totalBoxes: 9,
          statusCounts: {
            queued: 1,
            picking: 2,
            short_pick_recovery: 1,
            ready_to_pack: 1,
            packing: 1,
            completed: 3,
            excluded: 2,
            withdrawing: 1,
          },
        })
      )
    ).toEqual({
      done: 3,
      total: 9,
      picking: 3,
      packing: 2,
      out: 3,
      percent: 33,
    });
  });

  it('shows a canceled batch with only excluded boxes as 0 / 0 without a broken bar', () => {
    expect(
      batchProgress(item({ totalBoxes: 0, statusCounts: { excluded: 4 } }))
    ).toEqual({
      done: 0,
      total: 0,
      picking: 0,
      packing: 0,
      out: 4,
      percent: 0,
    });
  });

  it('reads an old core response without the new counts as zeros', () => {
    expect(batchProgress(item())).toEqual({
      done: 0,
      total: 0,
      picking: 0,
      packing: 0,
      out: 0,
      percent: 0,
    });
  });
});

describe('periodRange', () => {
  it('covers the whole end day by ending at the next local midnight', () => {
    expect(periodRange('2026-12-01', '2026-12-08')).toEqual({
      createdFrom: new Date(2026, 11, 1).toISOString(),
      createdTo: new Date(2026, 11, 9).toISOString(),
    });
  });

  it('offers the fixed periods without a custom one', () => {
    expect(BATCH_PERIODS.map((period) => period.label)).toEqual([
      '3개월',
      '한달',
      '일주일',
      '오늘',
    ]);
  });
});

describe('isEmptyBatch', () => {
  it('is a created batch with no boxes', () => {
    expect(isEmptyBatch(item({ status: 'created', totalBoxes: 0 }))).toBe(true);
    expect(isEmptyBatch(item({ status: 'created', totalBoxes: 3 }))).toBe(false);
    expect(isEmptyBatch(item({ status: 'created' }))).toBe(false);
    expect(isEmptyBatch(item({ status: 'picking', totalBoxes: 0 }))).toBe(false);
  });
});

describe('stalledDays', () => {
  const now = new Date(2026, 11, 10, 15, 0);

  it('counts days since creation for a picking batch made before today', () => {
    expect(
      stalledDays(item({ createdAt: new Date(2026, 11, 4, 15, 30).toISOString() }), now)
    ).toBe(6);
  });

  it('is null for a batch made today or not in progress', () => {
    expect(
      stalledDays(item({ createdAt: new Date(2026, 11, 10, 9, 0).toISOString() }), now)
    ).toBeNull();
    expect(
      stalledDays(
        item({ status: 'created', createdAt: new Date(2026, 11, 4).toISOString() }),
        now
      )
    ).toBeNull();
  });
});
