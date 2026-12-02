import type { SyncStatus, UpdateSyncStatus } from '../../types';

export type CycleStarter = { kind: 'user'; userId: string; name: string | null } | { kind: 'cron' };

export type CycleStartedBy = { kind: 'user'; name?: string } | { kind: 'cron' };

export type RunningCycle = { runningSince: Date; startedBy: CycleStartedBy };

export const CRON_STARTER: CycleStarter = { kind: 'cron' };

function displayNameOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const name = value.trim();
  if (!name || name.includes('@') || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(name)) return null;

  return name.slice(0, 100);
}

/** 이름이 없으면 시작자 ID·로그인 ID·이메일을 화면용 이름으로 바꾸지 않는다. */
export function userStarterOf(user: {
  userId?: unknown;
  name?: unknown;
  login_id?: unknown;
  email?: unknown;
}): CycleStarter {
  const userId = typeof user.userId === 'string' ? user.userId : '';
  return { kind: 'user', userId, name: displayNameOf(user.name) };
}

export function startedByOf(starter: CycleStarter): CycleStartedBy {
  if (starter.kind === 'cron') return { kind: 'cron' };

  const name = displayNameOf(starter.name);
  return { kind: 'user', ...(name ? { name } : {}) };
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

  if (record.runStartedByKind === 'user') {
    const name = displayNameOf(record.runStartedByName);
    return { runningSince: record.runStartedAt, startedBy: { kind: 'user', ...(name ? { name } : {}) } };
  }

  return null;
}
