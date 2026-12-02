'use client';

import React from 'react';
import { ChevronDown } from 'lucide-react';
import {
  useMatchingFilter,
  type MatchingFilter,
} from '../../contexts/filter.context';
import {
  CHECK_LABEL,
  CHIP,
  LABEL_CELL,
  MUTED,
  SELECT_ARROW,
  SELECT_CHIP,
  VALUE_CELL,
} from '../mockup-styles';

const SALES_CHANNEL_OPTIONS = [
  { value: 'all', label: '전체 판매처' },
  { value: 'medusa', label: '자사몰 (Medusa)' },
  { value: 'naver', label: '네이버 스마트스토어' },
  { value: 'coupang', label: '쿠팡' },
  { value: '3pl', label: '수기·기타' },
];

type KeywordType = MatchingFilter['keywordType'];

const KEYWORD_TYPE_OPTIONS: {
  value: KeywordType;
  label: string;
  placeholder: string;
}[] = [
  {
    value: 'sellerProductName',
    label: '판매처 상품명',
    placeholder: '상품명이나 옵션',
  },
  { value: 'orderNumber', label: '주문번호', placeholder: '주문번호' },
  { value: 'customerName', label: '고객명', placeholder: '고객명' },
];

const isKeywordType = (value: string): value is KeywordType =>
  KEYWORD_TYPE_OPTIONS.some((option) => option.value === value);

export function FilterBox() {
  const { filters, setFilters, applySearch } = useMatchingFilter();
  const custom = filters.dateType === 'custom';
  const keywordPlaceholder =
    KEYWORD_TYPE_OPTIONS.find((option) => option.value === filters.keywordType)
      ?.placeholder ?? '';

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') applySearch();
  };

  return (
    <div>
      <table className="w-full border-collapse border-t-2 border-t-[#066d9b]">
        <tbody>
          <tr>
            <th scope="row" className={LABEL_CELL}>
              판매처
            </th>
            <td className={VALUE_CELL}>
              <span className="relative inline-flex min-w-[140px]">
                <select
                  aria-label="판매처"
                  className={SELECT_CHIP}
                  value={filters.sellerCategory || 'all'}
                  onChange={(e) =>
                    setFilters({
                      sellerCategory:
                        e.target.value === 'all' ? undefined : e.target.value,
                    })
                  }
                >
                  {SALES_CHANNEL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className={SELECT_ARROW} />
              </span>
            </td>
          </tr>
          <tr>
            <th scope="row" className={LABEL_CELL}>
              필터
            </th>
            <td className={VALUE_CELL}>
              <label className={CHECK_LABEL}>
                <input
                  type="checkbox"
                  checked={filters.excludeMatched}
                  onChange={(e) =>
                    setFilters({ excludeMatched: e.target.checked })
                  }
                />
                재고 연결 안 된 것만
              </label>
              <label className={CHECK_LABEL}>
                <input
                  type="checkbox"
                  checked={filters.showCanceledOrders}
                  onChange={(e) =>
                    setFilters({ showCanceledOrders: e.target.checked })
                  }
                />
                취소주문 표시
              </label>
              <label className={CHECK_LABEL}>
                <input
                  type="checkbox"
                  checked={filters.excludeShipped}
                  onChange={(e) =>
                    setFilters({ excludeShipped: e.target.checked })
                  }
                />
                발송완료 제외
              </label>
            </td>
          </tr>
          <tr>
            <th scope="row" className={LABEL_CELL}>
              주문일자
            </th>
            <td className={VALUE_CELL}>
              <div className="flex flex-wrap items-center gap-2">
                <label className={`${CHECK_LABEL} mr-0`}>
                  <input
                    type="radio"
                    name="matching-date-type"
                    checked={filters.dateType === 'today'}
                    onChange={() => setFilters({ dateType: 'today' })}
                  />
                  오늘
                </label>
                <label className={CHECK_LABEL}>
                  <input
                    type="radio"
                    name="matching-date-type"
                    checked={custom}
                    onChange={() => setFilters({ dateType: 'custom' })}
                  />
                  임의기간
                </label>
                <input
                  type="date"
                  aria-label="시작일"
                  className={CHIP}
                  disabled={!custom}
                  value={filters.startDate ?? ''}
                  onChange={(e) =>
                    setFilters({ startDate: e.target.value || undefined })
                  }
                />
                ~
                <input
                  type="date"
                  aria-label="종료일"
                  className={CHIP}
                  disabled={!custom}
                  value={filters.endDate ?? ''}
                  onChange={(e) =>
                    setFilters({ endDate: e.target.value || undefined })
                  }
                />
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row" className={LABEL_CELL}>
              판매처 상품명
            </th>
            <td className={VALUE_CELL}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="relative inline-flex">
                  <select
                    aria-label="검색 종류"
                    className={SELECT_CHIP}
                    value={filters.keywordType}
                    onChange={(e) => {
                      if (isKeywordType(e.target.value)) {
                        setFilters({ keywordType: e.target.value });
                      }
                    }}
                  >
                    {KEYWORD_TYPE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" className={SELECT_ARROW} />
                </span>
                <input
                  type="text"
                  aria-label="검색어"
                  className={`${CHIP} min-w-[220px] placeholder:text-[#999]`}
                  placeholder={keywordPlaceholder}
                  value={filters.keyword || ''}
                  onChange={(e) => setFilters({ keyword: e.target.value })}
                  onKeyDown={handleKeyDown}
                />
              </div>
              {filters.keywordType === 'orderNumber' && (
                <p className={`${MUTED} mt-1`}>
                  주문번호로 찾을 땐 날짜·재고 연결 안 된 것만·발송완료 제외를
                  적용하지 않습니다.
                </p>
              )}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="my-4 text-center">
        <button
          type="button"
          className="h-[34px] cursor-pointer rounded-[3px] border border-[#00549b] bg-[#00549b] px-[26px] text-[15px] font-bold text-white"
          onClick={applySearch}
        >
          검색
        </button>
      </div>
    </div>
  );
}
