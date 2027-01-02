'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import type {
  OrderKeywordType,
  OrderSecondaryKeywordType,
  SalesOrderStatus,
} from '@/lib/types/dto/orders';
import type { SalesChannelSite } from '@/lib/api/domains/sales-channel/vocabulary';

type Search = {
  type?: OrderKeywordType;
  keyword?: string;
  secondaryType?: OrderSecondaryKeywordType;
  secondaryKeyword?: string;
  channel?: SalesChannelSite;
  status?: SalesOrderStatus;
  startDate?: string;
  endDate?: string;
  unshippedOnly?: boolean;
  missingWaybillOnly?: boolean;
  defaultWeek?: boolean;
  exactOrderNoFirst?: boolean;
};

function useSearchStateValues(management: boolean) {
  const [keywordType, setKeywordType] = useState<OrderKeywordType>(
    management ? 'all' : 'orderNo'
  );
  const [keyword, setKeyword] = useState('');
  const [secondaryKeywordType, setSecondaryKeywordType] =
    useState<OrderSecondaryKeywordType>('orderNo');
  const [secondaryKeyword, setSecondaryKeyword] = useState('');
  const [secondaryEnabled, setSecondaryEnabled] = useState(false);
  const [channel, setChannel] = useState<SalesChannelSite | ''>('');
  const [status, setStatus] = useState<SalesOrderStatus | ''>('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [defaultUnshipped, setDefaultUnshipped] = useState(management);
  const [defaultMissingWaybill, setDefaultMissingWaybill] =
    useState(management);
  const [defaultWeek, setDefaultWeek] = useState(management);
  const [search, setSearch] = useState<Search | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  return {
    keywordType,
    setKeywordType,
    keyword,
    setKeyword,
    secondaryKeywordType,
    setSecondaryKeywordType,
    secondaryKeyword,
    setSecondaryKeyword,
    secondaryEnabled,
    setSecondaryEnabled,
    channel,
    setChannel,
    status,
    setStatus,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    defaultUnshipped,
    setDefaultUnshipped,
    defaultMissingWaybill,
    setDefaultMissingWaybill,
    defaultWeek,
    setDefaultWeek,
    search,
    setSearch,
    page,
    setPage,
    pageSize,
    setPageSize,
  };
}

type SearchState = ReturnType<typeof useSearchStateValues>;
const Context = createContext<SearchState | null>(null);

/** CS 경로 내부 이동에서 검색 결과를 메모리에만 보존한다. 연락처 등 검색어를 URL에 싣지 않는다. */
export function CsSearchStateProvider({ children }: { children: ReactNode }) {
  const state = useSearchStateValues(true);

  return <Context.Provider value={state}>{children}</Context.Provider>;
}

export function useCsSearchState(management: boolean): SearchState {
  const shared = useContext(Context);
  const local = useSearchStateValues(management);

  return shared ?? local;
}
