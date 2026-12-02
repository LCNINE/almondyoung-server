import type { SyncStatus, UpdateSyncStatus } from '../../types';

export type CycleStarter = { kind: 'user'; userId: string; name: string } | { kind: 'cron' };

export type CycleStartedBy = { kind: 'user'; name: string } | { kind: 'cron' };

export type RunningCycle = { runningSince: Date; startedBy: CycleStartedBy };

export const CRON_STARTER: CycleStarter = { kind: 'cron' };

/** 토큰의 name 은 user-service 가 싣는 실명이다. 옛 토큰엔 없어 아이디로 물러선다 */
export function userStarterOf(user: {
  userId?: unknown;
  name?: unknown;
  login_id?: unknown;
  email?: unknown;
}): CycleStarter {
  const userId = typeof user.userId === 'string' ? user.userId : '';
  const label = [user.name, user.login_id, user.email].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  return { kind: 'user', userId, name: label ?? userId };
}

export function startedByOf(starter: CycleStarter): CycleStartedBy {
  return starter.kind === 'user' ? { kind: 'user', name: starter.name } : { kind: 'cron' };
}

export function starterColumns(starter: CycleStarter, at: Date): Partial<UpdateSyncStatus> {
  return {
    runStartedAt: at,
    runStartedByKind: starter.kind,
    runStartedById: starter.kind === 'user' ? starter.userId : null,
    runStartedByName: starter.kind === 'user' ? starter.name : null,
  };
}

// 끝난 주기의 기록은 지금 도는 사람이 아니다
export function runningCycleOf(
  record: Pick<SyncStatus, 'status' | 'runStartedAt' | 'runStartedByKind' | 'runStartedByName'> | null,
): RunningCycle | null {
  if (record?.status !== 'in_progress' || !record.runStartedAt) {
    return null;
  }

  if (record.runStartedByKind === 'cron') {
    return { runningSince: record.runStartedAt, startedBy: { kind: 'cron' } };
  }

  if (record.runStartedByKind === 'user' && record.runStartedByName) {
    return { runningSince: record.runStartedAt, startedBy: { kind: 'user', name: record.runStartedByName } };
  }

  return null;
}
