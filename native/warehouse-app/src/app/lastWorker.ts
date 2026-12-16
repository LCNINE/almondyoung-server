import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';

const STORAGE_KEY = 'almondwms.lastWorker';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface LastWorker {
  name: string;
  at: number;
}

export function readLastWorker(
  prefs: DevicePrefs = localStoragePrefs
): LastWorker | null {
  const raw = prefs.get(STORAGE_KEY);
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'name' in parsed &&
      'at' in parsed &&
      typeof parsed.name === 'string' &&
      parsed.name !== '' &&
      typeof parsed.at === 'number'
    ) {
      return { name: parsed.name, at: parsed.at };
    }

    return null;
  } catch {
    return null;
  }
}

/** 이름을 모르면(작업자 정보를 아직 못 받음) 남은 이름에 시각만 새로 적는다. */
export function touchLastWorker(
  name: string | null,
  prefs: DevicePrefs = localStoragePrefs,
  now: number = Date.now()
): void {
  const known = name ?? readLastWorker(prefs)?.name;
  if (!known) return;

  prefs.set(STORAGE_KEY, JSON.stringify({ name: known, at: now }));
}

export function forgetLastWorker(prefs: DevicePrefs = localStoragePrefs) {
  prefs.remove(STORAGE_KEY);
}

const seoulDay = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(date);

const seoulTime = (date: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);

export function lastUsedText(at: number, now: Date): string {
  const then = new Date(at);
  const day = seoulDay(then);

  if (day === seoulDay(now)) return `오늘 ${seoulTime(then)}`;

  if (day === seoulDay(new Date(now.getTime() - DAY_MS)))
    return `어제 ${seoulTime(then)}`;

  const [, month, date] = day.split('-').map(Number);

  return `${month}월 ${date}일`;
}
