import { kstToday } from '@/features/order/matching/lib/date-key';

export type CsDatePreset = 'today' | 'yesterday' | 'week' | 'month';

const DAYS_BACK: Record<CsDatePreset, readonly [number, number]> = {
  today: [0, 0],
  yesterday: [1, 1],
  week: [6, 0],
  month: [29, 0],
};

/** 서버가 한국 달력일로 해석하는 주문일 시작·끝을 만든다. */
export function csOrderDateRange(preset: CsDatePreset, today = kstToday()) {
  const [startDaysBack, endDaysBack] = DAYS_BACK[preset];
  const start = new Date(`${today}T00:00:00.000Z`);
  const end = new Date(start);

  start.setUTCDate(start.getUTCDate() - startDaysBack);
  end.setUTCDate(end.getUTCDate() - endDaysBack);

  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}
