import type { UpdateSyncStatus } from '../types';
import { SyncStatusService } from './sync-status.service';

/** 행 하나짜리 `sync_statuses`. 서비스가 쓰는 조회·추가·갱신 모양만 흉내 낸다. */
function setup() {
  let row: UpdateSyncStatus | undefined;
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => (row ? [row] : []) }) }) }),
    insert: () => ({ values: async (value: UpdateSyncStatus) => void (row = value) }),
    update: () => ({ set: (value: UpdateSyncStatus) => ({ where: async () => void (row = { ...row, ...value }) }) }),
  };
  const service = new SyncStatusService({ db } as any);
  const complete = (caughtUp?: boolean) =>
    service.recordSyncComplete('naver' as any, 'orders', { eventCount: 0, processingTime: 1, caughtUp });
  return { service, complete, caughtUpAt: () => row?.caughtUpAt };
}

describe('SyncStatusService — 수집이 따라잡은 시각 (#1246)', () => {
  it('다 읽고 끝나면 채운다', async () => {
    const { service, complete, caughtUpAt } = setup();

    await service.recordSyncStart('naver' as any, 'orders');
    await complete(true);

    expect(caughtUpAt()).toBeInstanceOf(Date);
  });

  it('덜 읽었거나 알려 주지 않은 주기는 비워 둔다', async () => {
    for (const caughtUp of [false, undefined]) {
      const { service, complete, caughtUpAt } = setup();
      await service.recordSyncStart('naver' as any, 'orders');
      await complete(caughtUp);
      expect(caughtUpAt()).toBeNull();
    }
  });

  it('다음 수집이 시작되면 비우고, 그 수집이 실패하면 빈 채로 둔다', async () => {
    const { service, complete, caughtUpAt } = setup();
    await complete(true);

    await service.recordSyncStart('naver' as any, 'orders');
    expect(caughtUpAt()).toBeNull();

    await service.recordSyncFailure('naver' as any, 'orders', { message: 'naver 500' });
    expect(caughtUpAt()).toBeNull();
  });
});
