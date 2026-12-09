'use client';

import type { OutboundPreparationSummary } from '@/lib/types/dto/fulfillment';
import { channelLabel } from '../preparation-search';

const HEAD =
  'h-9 border-r border-[#dfe2e7] bg-[#f5f6f8] px-2 text-center font-semibold whitespace-nowrap last:border-r-0';
const CELL =
  'border-r border-b border-[#e6e8ec] px-2.5 py-1.5 text-center tabular-nums last:border-r-0';
const BOX =
  'overflow-x-auto border-t-2 border-b border-t-primary border-b-[#c9ced6]';

// 판매처별 자세히 보기. 고른 판매처와 상관없이 다른 조건으로 센 장수다
export function ChannelCountsTable({
  counts,
}: {
  counts: NonNullable<OutboundPreparationSummary['channelCounts']>;
}) {
  if (counts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        판매처별로 셀 상자가 없어요.
      </p>
    );
  }

  return (
    <div className={BOX}>
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <caption className="sr-only">판매처별 인쇄대기 송장 수</caption>
        <thead>
          <tr className="border-b">
            {['판매처', '완전출고', '부분출고', '출고불가', '합계'].map(
              (column) => (
                <th key={column} scope="col" className={HEAD}>
                  {column}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {counts.map((count) => (
            <tr key={count.channel}>
              <th scope="row" className={`${CELL} font-semibold`}>
                {channelLabel(count.channel)}
              </th>
              <td className={CELL}>{count.ready}장</td>
              <td className={CELL}>{count.partial}장</td>
              <td className={CELL}>{count.unavailable}장</td>
              <td className={`${CELL} font-semibold`}>
                {count.ready + count.partial + count.unavailable}장
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
        여러 판매처 주문을 합포장한 상자는 판매처마다 셉니다.
      </p>
    </div>
  );
}

// 일자별 인쇄대기 송장 현황. 날짜를 누르면 그 하루로 검색한다
export function DateCountsTable({
  counts,
  disabled,
  onPick,
}: {
  counts: NonNullable<OutboundPreparationSummary['dateCounts']>;
  disabled: boolean;
  onPick: (date: string) => void;
}) {
  if (counts.length === 0) {
    return null;
  }

  const pairs = Array.from({ length: Math.ceil(counts.length / 2) }, (_, row) =>
    counts.slice(row * 2, row * 2 + 2)
  );

  return (
    <section className="space-y-2" aria-label="일자별 인쇄대기 송장 현황">
      <h2 className="font-semibold">● 일자별 인쇄대기 송장 현황</h2>
      <div className={BOX}>
        <table className="w-full min-w-[480px] border-collapse text-sm">
          <caption className="sr-only">일자별 인쇄대기 송장 현황</caption>
          <thead>
            <tr className="border-b">
              {['주문일자', '송장수', '주문일자', '송장수'].map(
                (column, index) => (
                  <th key={index} scope="col" className={HEAD}>
                    {column}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody>
            {pairs.map((pair) => (
              <tr key={pair[0].date}>
                {[0, 1].map((index) => {
                  const count = pair[index];

                  return count ? (
                    <DateCell
                      key={count.date}
                      date={count.date}
                      count={count.count}
                      disabled={disabled}
                      onPick={onPick}
                    />
                  ) : (
                    <td key={index} colSpan={2} className={CELL} />
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function DateCell({
  date,
  count,
  disabled,
  onPick,
}: {
  date: string;
  count: number;
  disabled: boolean;
  onPick: (date: string) => void;
}) {
  return (
    <>
      <td className={CELL}>{date}</td>
      <td className={CELL}>
        <button
          type="button"
          className="min-h-7 min-w-10 font-semibold text-primary underline underline-offset-2 disabled:text-muted-foreground disabled:no-underline"
          aria-label={`${date} 주문 ${count}장만 보기`}
          disabled={disabled}
          onClick={() => onPick(date)}
        >
          {count}
        </button>
      </td>
    </>
  );
}
