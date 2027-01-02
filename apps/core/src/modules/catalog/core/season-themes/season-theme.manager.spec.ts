import { BadRequestError, ConflictError } from '@app/shared';
import { SeasonThemeEntity } from '../../schema/catalog.schema.types';
import { SeasonThemeManager } from './season-theme.manager';

const existing: SeasonThemeEntity = {
  id: 'theme-1',
  kind: 'snow',
  intensity: 'low',
  displayStartAt: new Date('2026-12-01T00:00:00.000Z'),
  displayEndAt: new Date('2027-02-28T00:00:00.000Z'),
  isActive: true,
  deletedAt: null,
  deletedBy: null,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  createdBy: null,
  updatedBy: null,
};

function makeManager({
  current = existing,
  overlapping,
}: { current?: SeasonThemeEntity; overlapping?: SeasonThemeEntity } = {}) {
  const calls: string[] = [];
  const saved: Record<string, unknown>[] = [];

  const save = (values: Record<string, unknown>) => {
    calls.push('save');
    saved.push(values);
    return Promise.resolve([{ ...current, ...values }]);
  };

  const tx = {
    execute: () => {
      calls.push('lock');
      return Promise.resolve();
    },
    insert: () => ({ values: (values: Record<string, unknown>) => ({ returning: () => save(values) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({ where: () => ({ returning: () => save(values) }) }),
    }),
  };

  const db = { run: (cb: (trx: typeof tx) => Promise<unknown>) => cb(tx) };
  const reader = {
    findById: jest.fn().mockResolvedValue(current),
    findOverlapping: jest.fn(() => {
      calls.push('check');
      return Promise.resolve(overlapping);
    }),
  };

  return { manager: new SeasonThemeManager(db as never, reader as never), reader, saved, calls };
}

const input = {
  kind: 'snow' as const,
  intensity: 'medium' as const,
  displayStartAt: '2026-12-29T00:00:00.000Z',
  displayEndAt: '2027-02-28T00:00:00.000Z',
};

describe('SeasonThemeManager', () => {
  it('잠근 뒤 겹침을 확인하고 저장한다', async () => {
    const { manager, saved, calls } = makeManager();

    await manager.create(input, 'admin-1');

    expect(calls).toEqual(['lock', 'check', 'save']);
    expect(saved[0]).toMatchObject({ kind: 'snow', intensity: 'medium', isActive: true, createdBy: 'admin-1' });
  });

  it('켜진 테마와 기간이 겹치면 거부한다', async () => {
    const { manager, saved } = makeManager({ overlapping: existing });

    await expect(manager.create(input)).rejects.toThrow(ConflictError);
    expect(saved).toHaveLength(0);
  });

  it('꺼 둔 채 등록하면 겹쳐도 저장한다', async () => {
    const { manager, saved } = makeManager({ overlapping: existing });

    await manager.create({ ...input, isActive: false });

    expect(saved[0]).toMatchObject({ isActive: false });
  });

  it('꺼 둔 테마를 켤 때도 겹침을 확인하고 자기 자신은 뺀다', async () => {
    const { manager, reader } = makeManager({ current: { ...existing, isActive: false }, overlapping: existing });

    await expect(manager.update('theme-1', { isActive: true })).rejects.toThrow(ConflictError);
    expect(reader.findOverlapping).toHaveBeenCalledWith(
      { startAt: existing.displayStartAt, endAt: existing.displayEndAt, excludeId: 'theme-1' },
      expect.anything(),
    );
  });

  it('한쪽 날짜만 고쳐도 기간이 뒤집히면 거부한다', async () => {
    const { manager } = makeManager();

    await expect(manager.update('theme-1', { displayEndAt: '2026-11-01T00:00:00.000Z' })).rejects.toThrow(
      BadRequestError,
    );
  });
});
