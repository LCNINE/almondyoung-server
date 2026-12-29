'use client';

import { useState } from 'react';
import { Can } from '@/components/auth/can';
import {
  useCustomerReturns,
  useRecordCustomerReturnArrival,
  useRecordCustomerReturnInspection,
} from '@/lib/services/customer-returns';
import type { CustomerReturnListItem } from '@/lib/types/dto/customer-returns';
import { cn } from '@/lib/utils/ui';
import { canReceive } from '../../receive-form';
import {
  conditionQuery,
  type ReturnListConditions,
} from '../../return-list-conditions';
import { CustomerReturnSheet } from '../customer-return-sheet';
import { ReceiveDialog } from '../receive-dialog';
import type { ReceiveTarget } from '../receive-dialog/use-receive-returns';
import { TABLE, TOOL_BUTTON } from '../screen-styles';
import { ReturnRow } from './return-row';
import { SearchForm } from './search-form';

const PAGE_SIZE = 20;

const COLUMNS = [
  { label: '종류', width: 'w-[5%]' },
  { label: '주문번호', width: 'w-[11%]' },
  { label: '고객', width: 'w-[7%]' },
  { label: '상품명 · 옵션', width: 'w-[25%]' },
  { label: '회수수량', width: 'w-[6%]' },
  { label: '사유', width: 'w-[10%]' },
  { label: '회수 송장', width: 'w-[10%]' },
  { label: '요청일', width: 'w-[8%]' },
  { label: '상태', width: 'w-[8%]' },
  { label: '입고처리', width: 'w-[7%]' },
];

const toTarget = (row: CustomerReturnListItem): ReceiveTarget => ({
  id: row.id,
  orderNo: row.orderNo,
  customerName: row.customerName,
  kind: row.kind,
});

interface Props {
  conditions: ReturnListConditions;
  onSearch: (conditions: ReturnListConditions) => void;
}

export function CustomerReturnsTable({ conditions, onSearch }: Props) {
  const conditionKey = JSON.stringify(conditions);
  const [shownKey, setShownKey] = useState(conditionKey);
  const [page, setPage] = useState(1);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<CustomerReturnListItem | null>(null);
  const [receiving, setReceiving] = useState<ReceiveTarget[] | null>(null);

  const { data, isLoading, isError, isPlaceholderData, refetch } =
    useCustomerReturns({
      ...conditionQuery(conditions),
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });

  const rows = data?.items;
  const [shownRows, setShownRows] = useState(rows);
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const receivable = (rows ?? []).filter((row) => canReceive(row.status));
  const picked = receivable.filter((row) => pickedIds.includes(row.id));

  if (shownKey !== conditionKey) {
    setShownKey(conditionKey);
    setPage(1);
    setPickedIds([]);
  } else if (data && !isPlaceholderData && page > totalPages) {
    setPage(totalPages);
  }

  if (shownRows !== rows) {
    setShownRows(rows);
    setPickedIds(picked.map((row) => row.id));
  }

  const search = (next: ReturnListConditions) => {
    setPage(1);
    setPickedIds([]);

    if (JSON.stringify(next) === conditionKey) {
      void refetch();
    } else {
      onSearch(next);
    }
  };

  const movePage = (next: number) => {
    setPage(next);
    setPickedIds([]);
  };

  const unpick = (id: string) =>
    setPickedIds((current) => current.filter((pickedId) => pickedId !== id));

  const toggle = (id: string) =>
    setPickedIds(
      pickedIds.includes(id)
        ? pickedIds.filter((pickedId) => pickedId !== id)
        : [...pickedIds, id]
    );

  const allPicked =
    receivable.length > 0 && picked.length === receivable.length;

  return (
    <div className="px-3 pb-6 text-[13px] text-[#222]">
      <SearchForm
        applied={conditions}
        attentionCount={data?.attentionCount ?? 0}
        onSearch={search}
      />

      <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
        <span>
          총 <b>{total}</b>건
        </span>
        <Can
          run={[
            useRecordCustomerReturnArrival,
            useRecordCustomerReturnInspection,
          ]}
        >
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={isPlaceholderData || picked.length === 0}
            onClick={() => setReceiving(picked.map(toTarget))}
          >
            선택 입고처리{picked.length > 0 && ` ${picked.length}건`}
          </button>
        </Can>
      </div>

      {isError ? (
        <p role="alert" className="py-6 text-center text-[#a94442]">
          반품·교환 목록을 불러오지 못했어요.{' '}
          <button
            type="button"
            className={TOOL_BUTTON}
            onClick={() => void refetch()}
          >
            다시 불러오기
          </button>
        </p>
      ) : (
        <div
          className={cn('overflow-x-auto', isPlaceholderData && 'opacity-60')}
          aria-busy={isLoading || isPlaceholderData}
        >
          <table className={cn(TABLE, 'min-w-[1080px]')}>
            <thead>
              <tr>
                <th scope="col" className="w-[3%]">
                  <Can
                    run={[
                      useRecordCustomerReturnArrival,
                      useRecordCustomerReturnInspection,
                    ]}
                  >
                    <input
                      type="checkbox"
                      aria-label="모두 선택"
                      className="size-3.5 align-middle accent-[#0b6ff0]"
                      checked={allPicked}
                      disabled={isPlaceholderData || receivable.length === 0}
                      onChange={() =>
                        setPickedIds(
                          allPicked ? [] : receivable.map((row) => row.id)
                        )
                      }
                    />
                  </Can>
                </th>
                {COLUMNS.map(({ label, width }) => (
                  <th key={label} scope="col" className={width}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows?.map((row) => (
                <ReturnRow
                  key={row.id}
                  row={row}
                  picked={pickedIds.includes(row.id)}
                  disabled={isPlaceholderData}
                  onToggle={() => toggle(row.id)}
                  onReceive={() => setReceiving([toTarget(row)])}
                  onOpen={() => setSelected(row)}
                />
              ))}
            </tbody>
          </table>
          {rows?.length !== 0 ? null : (
            <p className="border-b border-[#d4d4d4] py-[50px] text-center text-[15px] text-[#6b6b6b]">
              {conditions.bucket === 'receiving'
                ? '입고할 반품이 없어요'
                : '조건에 맞는 반품·교환이 없어요'}
            </p>
          )}
          {isLoading && (
            <p className="border-b border-[#d4d4d4] py-[50px] text-center text-[#6b6b6b]">
              불러오는 중이에요
            </p>
          )}
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-3 flex items-center justify-center gap-2">
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={page <= 1}
            onClick={() => movePage(page - 1)}
          >
            이전
          </button>
          <span>
            {page} / {totalPages}
          </span>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={page >= totalPages}
            onClick={() => movePage(page + 1)}
          >
            다음
          </button>
        </div>
      )}

      <CustomerReturnSheet
        id={selected?.id ?? null}
        customerName={selected?.customerName ?? null}
        onClose={() => setSelected(null)}
      />
      {receiving && (
        <ReceiveDialog
          targets={receiving}
          onReceived={unpick}
          onClose={() => setReceiving(null)}
        />
      )}
    </div>
  );
}
