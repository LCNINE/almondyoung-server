'use client';

import { useState } from 'react';
import {
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import {
  dateRange,
  type DatePreset,
} from '@/features/mall/channel-listings/components/listing-search-form/search-query';
import { kstToday } from '@/features/statistics/as-of';
import { SALES_CHANNEL_SITE_OPTIONS } from '@/lib/api/domains/sales-channel/vocabulary';
import { reasonLabel } from '../../guidance';
import {
  QUARANTINE_REASONS,
  type QuarantineSearch,
} from '../quarantine-table/quarantine-rows';

const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'today', label: '오늘' },
  { value: 'week', label: '일주일' },
  { value: 'month', label: '한달' },
  { value: 'custom', label: '임의기간' },
];

type Props = {
  onSearch: (search: QuarantineSearch) => void;
};

export function QuarantineSearchForm({ onSearch }: Props) {
  const today = kstToday();
  const [channel, setChannel] = useState('');
  const [reason, setReason] = useState('');
  const [preset, setPreset] = useState<DatePreset>('all');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [externalOrderId, setExternalOrderId] = useState('');

  return (
    <form
      className="text-[12px]"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch({
          channel: channel || undefined,
          reason: reason || undefined,
          externalOrderId: externalOrderId.trim() || undefined,
          ...dateRange(preset, from, to, today),
        });
      }}
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">판매 채널</th>
            <td>
              <select
                aria-label="판매 채널"
                className={LIST_INPUT}
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
              >
                <option value="">전체 채널</option>
                {SALES_CHANNEL_SITE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </td>
            <th scope="row">사유</th>
            <td>
              <select
                aria-label="사유"
                className={LIST_INPUT}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              >
                <option value="">전체</option>
                {QUARANTINE_REASONS.map((value) => (
                  <option key={value} value={value}>
                    {reasonLabel(value)}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">수집일자</th>
            <td colSpan={3}>
              <div className="flex flex-wrap items-center gap-2.5">
                {DATE_PRESETS.map((option) => (
                  <label key={option.value} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="quarantine-date"
                      checked={preset === option.value}
                      onChange={() => setPreset(option.value)}
                    />
                    {option.label}
                  </label>
                ))}
                <input
                  type="date"
                  aria-label="수집 시작일"
                  className={LIST_INPUT}
                  value={from}
                  disabled={preset !== 'custom'}
                  onChange={(e) => setFrom(e.target.value)}
                />
                ~
                <input
                  type="date"
                  aria-label="수집 종료일"
                  className={LIST_INPUT}
                  value={to}
                  disabled={preset !== 'custom'}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">외부주문번호</th>
            <td colSpan={3}>
              <input
                type="text"
                aria-label="외부주문번호"
                className={`${LIST_INPUT} w-[300px]`}
                value={externalOrderId}
                onChange={(e) => setExternalOrderId(e.target.value)}
              />
            </td>
          </tr>
        </tbody>
      </table>

      <div className="my-3.5 flex justify-center">
        <button type="submit" className={`${LIST_BUTTON_PRIMARY} px-6`}>
          검색
        </button>
      </div>
    </form>
  );
}
