'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CanOpen } from '@/components/auth/can';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { CHANNEL } from '@/features/order/history/utils/channel-label';
import type { OrderInputRound } from '@/lib/api/domains/orders/order-inputs.client';
import {
  useManualOrderVendors,
  useOrderInputRounds,
} from '@/lib/services/orders/order-inputs';
import { cn } from '@/lib/utils/ui';
import { NO_VENDOR, historyHref, todayKst, uploadHref } from '../input-links';
import {
  CountBar,
  INPUT_BUTTON,
  INPUT_FIELD,
  INPUT_TABLE,
  InputFrame,
  InputRow,
  InputRows,
  LoadFailed,
  SearchButton,
} from '../input-ui';
import { VendorMark, VendorShortcut } from '../vendor-mark';
import { isRoundOf, roundAtText, unsavedCount } from './round-view';

const HOW: Record<OrderInputRound['kind'], string> = {
  excel: '엑셀 입력',
  channel: '자동 수집',
  direct: '개별 입력',
};
const MARK: Record<OrderInputRound['kind'], string | null> = {
  excel: '엑셀',
  channel: null,
  direct: '직접 입력',
};
const CHANNELS = ['medusa', 'naver', 'coupang'];
const COLUMNS = [90, 0, 190, 130, 0, 150];

export default function OrderInputRoundsTemplate() {
  const [draft, setDraft] = useState(() => ({ date: todayKst(), who: 'all' }));
  const [filter, setFilter] = useState(draft);
  const vendors = useManualOrderVendors();
  const rounds = useOrderInputRounds(filter.date);
  const operatorName = useOperatorNames(
    (rounds.data ?? []).map((round) => round.createdBy)
  );
  const rows = (rounds.data ?? []).filter((round) =>
    isRoundOf(round, filter.who)
  );
  const max = Math.max(0, ...rows.map((round) => round.orderCount));

  return (
    <InputFrame title="차수별 입력리스트" tab="rounds">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(draft);
          void rounds.refetch();
        }}
      >
        <InputRows>
          <InputRow label="입력일자">
            <input
              type="date"
              aria-label="입력일자"
              className={INPUT_FIELD}
              value={draft.date}
              onChange={(e) =>
                setDraft({ ...draft, date: e.target.value || todayKst() })
              }
            />
          </InputRow>
          <InputRow label="판매처">
            <select
              aria-label="판매처"
              className={cn(INPUT_FIELD, 'w-[180px]')}
              value={draft.who}
              onChange={(e) => setDraft({ ...draft, who: e.target.value })}
            >
              <option value="all">판매처전체</option>
              {CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {CHANNEL[channel]}
                </option>
              ))}
              {vendors.data?.map((vendor) => (
                <option key={vendor.id} value={vendor.id}>
                  {vendor.name}
                </option>
              ))}
              <option value="3pl">수기·사유 주문</option>
            </select>
          </InputRow>
        </InputRows>
        <SearchButton />
      </form>

      {rounds.isError && (
        <LoadFailed
          message="차수를 불러오지 못했습니다."
          onRetry={() => void rounds.refetch()}
        />
      )}
      <div className="overflow-x-auto">
        <table className={cn(INPUT_TABLE, 'min-w-[1000px] [&_td]:h-[52px]')}>
          <colgroup>
            {COLUMNS.map((width, i) => (
              <col key={i} style={width ? { width } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr className="h-[52px]">
              <th>바로가기</th>
              <th>판매처</th>
              <th>입력차수</th>
              <th>금액</th>
              <th>건수</th>
              <th>작업자</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((round) => {
              const unsaved = unsavedCount(round);
              const vendor = vendors.data?.find((v) => v.id === round.vendorId);

              return (
                <tr key={round.round}>
                  <td>
                    {vendor ? (
                      <VendorShortcut vendor={vendor} />
                    ) : (
                      <VendorMark
                        kind={
                          round.kind === 'channel' ? round.channel : round.kind
                        }
                        label={
                          MARK[round.kind] ??
                          CHANNEL[round.channel] ??
                          round.channel
                        }
                      />
                    )}
                  </td>
                  <td className="font-bold text-[#00427a]">
                    {round.vendorName ??
                      (round.kind === 'direct'
                        ? '수기·사유 주문'
                        : (CHANNEL[round.channel] ?? round.channel))}
                    {round.fileName && (
                      <span className="block text-[11px] font-normal break-all text-[#666]">
                        {round.fileName}
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="block">
                      <b>{round.round}차</b> | {HOW[round.kind]}
                    </span>
                    ({roundAtText(round.at)})
                  </td>
                  <td className="text-right! text-[#00427a]">
                    {round.amount.toLocaleString('ko-KR')}원
                  </td>
                  <td>
                    <div className="flex items-center gap-2">
                      <CountBar count={round.orderCount} max={max} />
                      <b>{round.orderCount.toLocaleString('ko-KR')}</b>
                      {unsaved > 0 && round.vendorId && (
                        <CanOpen screen="/order/input/upload">
                          <span>
                            / 새 주문{' '}
                            {(round.totalCount ?? 0).toLocaleString('ko-KR')}건
                          </span>
                          <Link
                            href={uploadHref(round.vendorId)}
                            className={INPUT_BUTTON}
                          >
                            다시 올리기
                          </Link>
                        </CanOpen>
                      )}
                      {round.orderCount > 0 && (
                        <RoundLink round={round} date={filter.date} />
                      )}
                    </div>
                  </td>
                  <td>
                    {round.kind === 'channel'
                      ? '자동'
                      : operatorName(round.createdBy) || '-'}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && !rounds.isError && (
              <tr>
                <td colSpan={COLUMNS.length}>
                  {rounds.isPending
                    ? '불러오는 중입니다.'
                    : '이 날짜에 입력된 주문이 없습니다.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </InputFrame>
  );
}

function RoundLink({ round, date }: { round: OrderInputRound; date: string }) {
  if (round.batchId) {
    return (
      <Link
        href={historyHref({ batchId: round.batchId })}
        className={INPUT_BUTTON}
      >
        주문 보기
      </Link>
    );
  }

  return (
    <Link
      href={historyHref({
        date,
        channel: round.channel,
        vendorId:
          round.vendorId ?? (round.kind === 'direct' ? NO_VENDOR : null),
      })}
      title={
        '시간대로는 거를 수 없어, 주문일자가 이 날짜인 같은 판매처 주문을 모두 엽니다.'
      }
      className={INPUT_BUTTON}
    >
      이 날짜 주문 보기
    </Link>
  );
}
