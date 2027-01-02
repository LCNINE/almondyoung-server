'use client';

import { useState } from 'react';
import { Brush, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { kstDaysAgo, kstToday } from '@/features/statistics/as-of';
import Link from 'next/link';
import { useDailyOrderStatus } from '@/lib/services/orders';
import { useDailyQuestionCounts } from '@/lib/services/qna';
import { useDailyReviewCounts } from '@/lib/services/review';
import { useDailyBusinessLicenseCounts } from '@/lib/services/business-licenses';
import { useDailySignups } from '@/lib/services/users';
import { useDailyPoints } from '@/lib/services/wallet';
import { cn } from '@/lib/utils/ui';
import {
  BRUSH_HEIGHT,
  CHART_BLOCK_HEIGHT,
  CHART_HEIGHT,
  CHART_MARGIN,
  LEGEND_CLASS,
  TOOLTIP_STYLE,
  X_AXIS_HEIGHT,
  yDomainMax,
} from '@/features/main/chart-style';
import { BrushTraveller } from '@/features/main/BrushTraveller';
import { useReadGate } from '@/features/main/read-gate';

const DAYS = 7;
const SIGNUP_COLOR = '#EC825F';

function useRange() {
  return { from: kstDaysAgo(DAYS - 1), to: kstToday() };
}

function dayLabel(bucket: string) {
  const [, month, day] = bucket.split('-');
  return `${month}월 ${day}일`;
}

function SortableDateHeader({ desc, onToggle }: { desc: boolean; onToggle: () => void }) {
  const Icon = desc ? ArrowDown : ArrowUp;
  return (
    <th className="h-[41px] px-2.5 text-left font-medium">
      <button type="button" onClick={onToggle} className="inline-flex cursor-pointer items-center gap-1 text-[#616161]">
        날짜 <Icon className="h-3.5 w-3.5" />
      </button>
    </th>
  );
}

function DayCell({ bucket, today, label }: { bucket: string; today: string; label?: string }) {
  const isToday = bucket === today;
  return (
    <td
      className={cn(
        'whitespace-nowrap px-3 py-3 font-medium text-[#616161]',
        isToday && 'border-l-[3px] border-l-[#1882C8] font-bold text-[#1C1C1C]',
      )}
    >
      {label ?? dayLabel(bucket)}
      {isToday ? (
        <span className="ml-1.5 rounded bg-[#1882C8] px-1 py-0.5 text-xs font-medium text-white">오늘</span>
      ) : null}
    </td>
  );
}

function Amount({ value, unit, bold }: { value: number | null; unit: string; bold?: boolean }) {
  if (value == null) return <span className="text-sm text-[#BDBDBD]">-</span>;
  return (
    <span className="whitespace-nowrap text-sm tabular-nums">
      <span className={cn('text-[#2B2B2B]', bold && 'font-bold')}>{value.toLocaleString('ko-KR')}</span>
      <span className="ml-0.5 text-[#757575]">{unit}</span>
    </span>
  );
}

export function MembersBoard() {
  const range = useRange();
  const today = kstToday();
  // 가입 수는 회원 조회 권한이다(적립금은 이 화면의 통계 권한) — 없으면 요청하지 않고 «가림».
  const signupGate = useReadGate(['customer.profile.read']);
  const signups = useDailySignups(range.from, range.to, { enabled: signupGate.enabled });
  const points = useDailyPoints(range.from, range.to);
  const signupsHidden = signupGate.hiddenReason;
  const [desc, setDesc] = useState(true);

  if (signups.isError && points.isError) {
    return <p className="py-6 text-center text-xs text-red-500">회원/적립금 현황을 불러오지 못했습니다.</p>;
  }

  // 권한이 없으면 캐시에 남은 값도 쓰지 않는다
  const signupsData = signups.isError || !signupGate.enabled ? undefined : signups.data;
  const pointsData = points.isError ? undefined : points.data;
  const signupsByDay = signupsData ? new Map(signupsData.series.map((point) => [point.bucket, point.count])) : null;
  const earnedByDay = pointsData ? new Map(pointsData.series.map((point) => [point.bucket, point.earnedAmount])) : null;
  const buckets = (signupsData?.series ?? pointsData?.series ?? []).map((point) => point.bucket);
  const rows = buckets.map((bucket) => ({
    bucket,
    signups: signupsByDay ? (signupsByDay.get(bucket) ?? 0) : null,
    earned: earnedByDay ? (earnedByDay.get(bucket) ?? 0) : null,
  }));
  const totalSignups = signupsData ? signupsData.series.reduce((sum, point) => sum + point.count, 0) : null;
  const totalEarned = pointsData ? pointsData.series.reduce((sum, point) => sum + point.earnedAmount, 0) : null;
  const tableRows = desc ? [...rows].reverse() : rows;
  const isLoading = signupGate.pending || signups.isLoading || points.isLoading;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div className="pt-3">
        <p className="mb-1 text-xs text-[#757575]">단위/명</p>
        <div style={{ height: CHART_BLOCK_HEIGHT }}>
          {signupsHidden ? (
            <p className="py-24 text-center text-xs text-gray-400">신규 회원 가입 현황 가림 — {signupsHidden}</p>
          ) : signups.isError || signupGate.failed ? (
            <p className="py-24 text-center text-xs text-red-500">신규 회원 가입 현황을 불러오지 못했습니다.</p>
          ) : isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : (
            <>
              <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
                <LineChart
                  data={rows.map((row) => ({ label: row.bucket.slice(5), signups: row.signups ?? 0 }))}
                  margin={CHART_MARGIN}
                >
                  <CartesianGrid stroke="#EBEBEB" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 13, fill: '#757575' }}
                    stroke="#707070"
                    height={X_AXIS_HEIGHT}
                    padding={{ left: 16, right: 16 }}
                  />
                  <YAxis
                    tick={{ fontSize: 12, fill: '#757575' }}
                    axisLine={false}
                    tickLine={false}
                    allowDecimals={false}
                    domain={[0, yDomainMax]}
                    tickCount={5}
                    width={32}
                  />
                  <Tooltip
                    contentStyle={TOOLTIP_STYLE}
                    cursor={{ stroke: '#707070', strokeDasharray: '3 3' }}
                    formatter={(value: number) => [`${value.toLocaleString('ko-KR')}명`, '신규 회원 가입']}
                  />
                  <Line
                    type="linear"
                    dataKey="signups"
                    stroke={SIGNUP_COLOR}
                    strokeWidth={2}
                    dot={{ r: 3, fill: '#fff', stroke: SIGNUP_COLOR, strokeWidth: 2 }}
                    activeDot={{ r: 5, fill: '#fff', stroke: SIGNUP_COLOR, strokeWidth: 2 }}
                  />
                  <Brush
                    dataKey="label"
                    height={BRUSH_HEIGHT}
                    stroke={SIGNUP_COLOR}
                    fill="#fff"
                    travellerWidth={20}
                    traveller={(props) => <BrushTraveller {...props} />}
                  />
                </LineChart>
              </ResponsiveContainer>
              <div className={LEGEND_CLASS}>
                <span className="inline-flex items-center gap-1.5">
                  <LineIcon color={SIGNUP_COLOR} />
                  신규 회원 가입 현황
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <SummaryCard
            label="총 신규 회원 가입 현황"
            value={totalSignups}
            unit="명"
            isLoading={signupGate.pending || signups.isLoading}
            hiddenReason={signupsHidden}
          />
          <SummaryCard label="총 적립금 적용 현황" value={totalEarned} unit="원" isLoading={points.isLoading} />
        </div>
        {signups.isError || points.isError ? (
          <p className="text-xs text-[#D71952]">
            {signups.isError ? '신규 회원 가입' : '적립금'} 데이터를 불러오지 못했습니다.
          </p>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-[#CCCCCC] bg-[#FAFAFA] text-[#616161]">
                <SortableDateHeader desc={desc} onToggle={() => setDesc((value) => !value)} />
                <th className="h-[41px] px-2.5 text-right font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    <LineIcon color={SIGNUP_COLOR} />
                    신규 회원 가입 현황
                  </span>
                </th>
                <th className="h-[41px] px-2.5 text-right font-medium">적립금 적용 현황</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? <SkeletonRows rows={DAYS} cols={2} /> : null}
              {(isLoading ? [] : tableRows).map((row) => (
                <tr
                  key={row.bucket}
                  className={cn('border-b border-[#EBEBEB]', row.bucket === today && 'bg-[#FAFDFE]')}
                >
                  <DayCell bucket={row.bucket} today={today} />
                  <td className="px-3 py-3 text-right">
                    {signupsHidden ? (
                      <span title={signupsHidden} className="text-gray-400">
                        가림
                      </span>
                    ) : (
                      <Amount value={row.signups} unit="명" bold={(row.signups ?? 0) > 0 || row.bucket === today} />
                    )}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <Amount value={row.earned} unit="원" bold={(row.earned ?? 0) > 0 || row.bucket === today} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SummaryCard({
  label,
  value,
  unit,
  isLoading,
  hiddenReason = null,
}: {
  label: string;
  value: number | null;
  unit: string;
  isLoading: boolean;
  /** 권한이 없어 가렸으면 그 이유 — «불러오지 못함»과 구분해 «가림»으로 그린다 */
  hiddenReason?: string | null;
}) {
  return (
    <div className="min-h-20 rounded-xl bg-[#F5F8FF] p-3">
      <p className="text-[13px] leading-5 text-[#616161]">{label}</p>
      {hiddenReason ? (
        <p title={hiddenReason} className="mt-1.5 text-sm leading-7 text-gray-400">
          가림
        </p>
      ) : isLoading ? (
        <Skeleton className="mt-1.5 h-7 w-20" />
      ) : value == null ? (
        <p className="mt-1.5 text-sm leading-7 text-gray-400">불러오지 못함</p>
      ) : (
        <p className="mt-1.5 leading-7">
          <span className="text-xl font-bold tabular-nums text-[#2B2B2B]">{value.toLocaleString('ko-KR')}</span>
          <span className="ml-0.5 text-base text-[#757575]">{unit}</span>
        </p>
      )}
    </div>
  );
}

function LineIcon({ color }: { color: string }) {
  return (
    <svg aria-hidden width="18" height="10" viewBox="0 0 18 10">
      <line x1="0" y1="5" x2="18" y2="5" stroke={color} strokeWidth="2" />
      <circle cx="9" cy="5" r="3" fill="#fff" stroke={color} strokeWidth="2" />
    </svg>
  );
}

// 결제 대기 단계는 없다(core 는 결제가 끝난 주문만 받는다). 옛 core 응답이 pending 을 세어 오면 숫자를 숨기지 않게 그 칸만 다시 보인다
const LEGACY_PENDING_COLUMN = { key: 'pending', label: '입금전' } as const;

const ORDER_COLUMNS = [
  { key: 'preparing', label: '상품준비중' },
  { key: 'shipping', label: '배송중' },
  { key: 'delivered', label: '배송완료' },
  { key: 'externalShipped', label: '외부 출고' },
  { key: 'cancelled', label: '취소' },
  { key: 'digital', label: '디지털' },
  { key: 'return', label: '반품' },
  { key: 'total', label: '주문합계' },
] as const;

type OrderColumn = (typeof ORDER_COLUMNS)[number] | typeof LEGACY_PENDING_COLUMN;
type OrderColumnKey = OrderColumn['key'];

export function orderColumnsFor(series: ReadonlyArray<{ pending: number }>): readonly OrderColumn[] {
  return series.some((point) => point.pending > 0) ? [LEGACY_PENDING_COLUMN, ...ORDER_COLUMNS] : ORDER_COLUMNS;
}

export function OrderStatusBoard() {
  const range = useRange();
  const today = kstToday();
  const orderGate = useReadGate(['order.order.read']);
  const query = useDailyOrderStatus(range.from, range.to, { enabled: orderGate.enabled });
  // 권한을 확인하기 전·없을 때는 캐시에 남은 값도 쓰지 않는다
  const data = orderGate.enabled ? query.data : undefined;
  const isLoading = orderGate.pending || query.isLoading;
  const isError = orderGate.failed || query.isError;
  const [desc, setDesc] = useState(true);

  if (orderGate.hiddenReason)
    return <p className="py-6 text-center text-xs text-gray-400">주문처리 현황 가림 — {orderGate.hiddenReason}</p>;
  if (isError) return <p className="py-6 text-center text-xs text-red-500">주문처리 현황을 불러오지 못했습니다.</p>;
  const series = data?.series ?? [];
  const sum = (key: OrderColumnKey) => series.reduce((total, point) => total + point[key], 0);
  const rows = desc ? [...series].reverse() : series;
  const columns = orderColumnsFor(series);

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-[#CCCCCC] bg-[#FAFAFA] text-[#616161]">
            <SortableDateHeader desc={desc} onToggle={() => setDesc((value) => !value)} />
            {columns.map((column) => (
              <th key={column.key} className="h-[41px] whitespace-nowrap px-2.5 text-right font-medium">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {isLoading ? <SkeletonRows rows={DAYS + 1} cols={columns.length} /> : null}
          {isLoading ? null : (
            <tr className="border-b border-[#EBEBEB] bg-[#F1F9FD]">
              <td className="border-l-[3px] border-l-[#1882C8] px-3 py-3 font-bold text-[#1C1C1C]">합계</td>
              {columns.map((column) => (
                <td key={column.key} className="px-3 py-3 text-right text-sm font-bold tabular-nums text-[#2B2B2B]">
                  {sum(column.key).toLocaleString('ko-KR')}
                </td>
              ))}
            </tr>
          )}
          {rows.map((point) => (
            <tr
              key={point.bucket}
              className={cn('border-b border-[#EBEBEB]', point.bucket === today && 'bg-[#FAFDFE]')}
            >
              <DayCell bucket={point.bucket} today={today} />
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={cn(
                    'px-3 py-3 text-right text-sm tabular-nums text-[#2B2B2B]',
                    (point[column.key] > 0 || point.bucket === today) && 'font-bold',
                  )}
                >
                  {point[column.key].toLocaleString('ko-KR')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SkeletonRows({ rows, cols }: { rows: number; cols: number }) {
  return Array.from({ length: rows }, (_, row) => (
    <tr key={row} className="border-b border-[#EBEBEB]">
      <td className="px-3 py-3">
        <Skeleton className="h-5 w-20" />
      </td>
      {Array.from({ length: cols }, (_, col) => (
        <td key={col} className="px-3 py-3">
          <Skeleton className="ml-auto h-5 w-10" />
        </td>
      ))}
    </tr>
  ));
}

function createdAtParam(fromDay: string, toDay: string) {
  return encodeURIComponent(
    JSON.stringify({
      $gte: new Date(`${fromDay}T00:00:00+09:00`).toISOString(),
      $lte: new Date(`${toDay}T23:59:59.999+09:00`).toISOString(),
    }),
  );
}

type CsColumn = {
  key: string;
  label: string;
  /** 같은 조건으로 거를 수 있는 목록이 없으면 null */
  href: ((fromDay: string, toDay: string) => string) | null;
  counts: Map<string, number> | null;
  isLoading: boolean;
  /** 권한이 없어 가린 열이면 그 이유 */
  hiddenReason: string | null;
};

export function CsBoard() {
  const range = useRange();
  const today = kstToday();
  // 열마다 조회 권한이 다르다 — 없는 열은 요청하지 않고 «가림».
  const questionGate = useReadGate(['cs.inquiry.read']);
  const reviewGate = useReadGate(['cs.review.read']);
  const claimGate = useReadGate(['order.order.read']);
  const licenseGate = useReadGate(['customer.profile.read']);
  const questions = useDailyQuestionCounts(range.from, range.to, { enabled: questionGate.enabled });
  const reviews = useDailyReviewCounts(range.from, range.to, { enabled: reviewGate.enabled });
  const claims = useDailyOrderStatus(range.from, range.to, { enabled: claimGate.enabled });
  const licenses = useDailyBusinessLicenseCounts(range.from, range.to, { enabled: licenseGate.enabled });
  const [desc, setDesc] = useState(true);

  // 권한을 확인한 열만 값을 쓴다 — 캐시에 남은 값이 합계로 새지 않게(가린 열이 있으면 합계도 «-»).
  const toMap = (
    gate: { enabled: boolean },
    query: { isError: boolean; data?: { series: Array<{ bucket: string; count: number }> } },
  ) =>
    !gate.enabled || query.isError || !query.data
      ? null
      : new Map(query.data.series.map((point) => [point.bucket, point.count]));
  const claimMap = (key: 'return') =>
    !claimGate.enabled || claims.isError || !claims.data
      ? null
      : new Map(claims.data.series.map((point) => [point.bucket, point[key]]));

  const columns: CsColumn[] = [
    {
      key: 'questions',
      label: '문의',
      href: (from, to) => `/cs/qna?createdAt=${createdAtParam(from, to)}`,
      counts: toMap(questionGate, questions),
      isLoading: questionGate.pending || questions.isLoading,
      hiddenReason: questionGate.hiddenReason,
    },
    {
      key: 'reviews',
      label: '리뷰',
      href: (from, to) => `/cs/reviews?createdAt=${createdAtParam(from, to)}`,
      counts: toMap(reviewGate, reviews),
      isLoading: reviewGate.pending || reviews.isLoading,
      hiddenReason: reviewGate.hiddenReason,
    },
    {
      key: 'returns',
      label: '반품 신청',
      href: null,
      counts: claimMap('return'),
      isLoading: claimGate.pending || claims.isLoading,
      hiddenReason: claimGate.hiddenReason,
    },
    {
      key: 'licenses',
      label: '사업자 신청',
      href: (from, to) => `/cs/business-licenses?createdAt=${createdAtParam(from, to)}`,
      counts: toMap(licenseGate, licenses),
      isLoading: licenseGate.pending || licenses.isLoading,
      hiddenReason: licenseGate.hiddenReason,
    },
  ];

  const isLoading = columns.some((column) => column.isLoading);
  const failed = columns
    .filter((column) => !column.isLoading && !column.hiddenReason && column.counts == null)
    .map((column) => column.label);
  const hidden = columns.filter((column) => column.hiddenReason);
  const days: string[] = [];
  for (let day = range.from; day <= range.to; day = nextDay(day)) days.push(day);
  const rows = desc ? [...days].reverse() : days;
  const valueOf = (column: CsColumn, day: string) => column.counts?.get(day) ?? 0;
  const sumOf = (column: CsColumn) => days.reduce((total, day) => total + valueOf(column, day), 0);
  const rowTotal = (day: string) =>
    columns.every((column) => column.counts)
      ? columns.reduce((total, column) => total + valueOf(column, day), 0)
      : null;
  const grandTotal = columns.every((column) => column.counts)
    ? columns.reduce((total, column) => total + sumOf(column), 0)
    : null;

  const cell = (column: CsColumn, value: number, fromDay: string, toDay: string, bold: boolean) => {
    if (column.hiddenReason) {
      return (
        <span title={column.hiddenReason} className="text-[#BDBDBD]">
          가림
        </span>
      );
    }

    if (column.counts == null) {
      return <span className="text-[#BDBDBD]">-</span>;
    }

    const text = value.toLocaleString('ko-KR');
    const tone = bold || value > 0 ? 'font-bold text-[#2B2B2B]' : 'text-[#9E9E9E]';

    return column.href ? (
      <Link
        href={column.href(fromDay, toDay)}
        aria-label={`${column.label} ${value}건 목록 보기`}
        className={cn('hover:underline', tone)}
      >
        {text}
      </Link>
    ) : (
      <span className={tone}>{text}</span>
    );
  };

  return (
    <div className="space-y-2">
      {failed.length > 0 ? (
        <p className="text-xs text-[#D71952]">{failed.join('·')} 데이터를 불러오지 못했습니다.</p>
      ) : null}
      {hidden.length > 0 ? (
        <p className="text-xs text-gray-400">
          {hidden.map((column) => `${column.label}: ${column.hiddenReason}`).join(' · ')}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-[#CCCCCC] bg-[#FAFAFA] text-[#616161]">
              <SortableDateHeader desc={desc} onToggle={() => setDesc((value) => !value)} />
              {columns.map((column) => (
                <th key={column.key} className="h-[41px] whitespace-nowrap px-2.5 text-right font-medium">
                  {column.label}
                </th>
              ))}
              <th className="h-[41px] whitespace-nowrap px-2.5 text-right font-medium">합계</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? <SkeletonRows rows={DAYS + 1} cols={columns.length + 1} /> : null}
            {isLoading ? null : (
              <tr className="border-b border-[#EBEBEB] bg-[#F1F9FD]">
                <td className="border-l-[3px] border-l-[#1882C8] px-3 py-3 font-bold text-[#1C1C1C]">합계</td>
                {columns.map((column) => (
                  <td key={column.key} className="px-3 py-3 text-right text-sm tabular-nums">
                    {cell(column, sumOf(column), range.from, range.to, true)}
                  </td>
                ))}
                <td className="px-3 py-3 text-right text-sm font-bold tabular-nums text-[#2B2B2B]">
                  {grandTotal == null ? '-' : grandTotal.toLocaleString('ko-KR')}
                </td>
              </tr>
            )}
            {isLoading
              ? null
              : rows.map((day) => {
                  const total = rowTotal(day);
                  return (
                    <tr key={day} className={cn('border-b border-[#EBEBEB]', day === today && 'bg-[#FAFDFE]')}>
                      <DayCell bucket={day} today={today} />
                      {columns.map((column) => (
                        <td key={column.key} className="px-3 py-3 text-right text-sm tabular-nums">
                          {cell(column, valueOf(column, day), day, day, day === today)}
                        </td>
                      ))}
                      <td
                        className={cn(
                          'px-3 py-3 text-right text-sm tabular-nums text-[#2B2B2B]',
                          (total ?? 0) > 0 && 'font-bold',
                        )}
                      >
                        {total == null ? '-' : total.toLocaleString('ko-KR')}
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function nextDay(day: string) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
