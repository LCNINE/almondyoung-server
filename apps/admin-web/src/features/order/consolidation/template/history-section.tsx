'use client';

import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { useQueryClient } from '@tanstack/react-query';
import { useSalesOrderRows } from '@/features/order/history/hooks/use-order-rows';
import { PAGE_SIZE } from '@/features/order/history/utils/build-query';
import {
  SALES_CHANNEL_SITE_OPTIONS,
  siteLabel,
} from '@/lib/api/domains/sales-channel/vocabulary';
import { optionTextOf } from '@/features/order/history/utils/option-text';
import {
  buildWorkRows,
  splitBlockOf,
  type WorkRow,
} from '@/features/order/history/utils/work-rows';
import {
  LIST_BUTTON_PRIMARY,
  LIST_LINK,
  LIST_MINI,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { OrderInputDialog } from '@/features/order/history/components/list/order-input-dialog';
import { BoxSplitDialog } from '@/features/order/history/components/list/split-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useSplitShipment } from '@/lib/services/orders';
import { orderQueryKeys } from '@/lib/services/orders/query-keys';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { cn } from '@/lib/utils/ui';
import {
  groupHistoryRows,
  isWholeBox,
  mergedBoxOf,
  type HistoryGroup,
} from '../history-groups';

type Opened =
  | { kind: 'input'; row: WorkRow; rows: WorkRow[] }
  | { kind: 'split'; row: WorkRow; rows: WorkRow[] };

const channelNameOf = (row: WorkRow) =>
  row.manualVendorName ?? siteLabel(row.channel);

export function HistorySection({ initialDate }: { initialDate: string }) {
  const [draftDate, setDraftDate] = useState(initialDate);
  const [date, setDate] = useState(initialDate);
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState<Opened | null>(null);

  const { canRun } = usePermissionCheck();
  const canSplit = canRun(useSplitShipment);
  const queryClient = useQueryClient();

  const closeDialog = () => {
    setOpened(null);
    void queryClient.invalidateQueries({
      queryKey: orderQueryKeys.consolidationBoardAll,
    });
  };

  const list = useSalesOrderRows({
    startDate: date,
    endDate: date,
    channels: channel ? [channel] : undefined,
    typeGroup: 'all',
    excludeTerminal: true,
    sort: 'oldest',
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });
  const rows = list.data.items;

  const orderIds = useMemo(
    () => [...new Set(rows.map((r) => r.orderId))],
    [rows]
  );
  const workView = useOrderWorkView(orderIds, { seededByList: true });
  const ready = workView.ready && list.listSettled;
  const workRows = useMemo(
    () => buildWorkRows(rows, workView.works),
    [rows, workView.works]
  );
  const groups = useMemo(() => groupHistoryRows(workRows), [workRows]);

  const openInput = (row: WorkRow) => {
    setOpened({
      kind: 'input',
      row,
      rows: workRows.filter((r) => r.orderId === row.orderId),
    });
  };

  const blockOf = (row: WorkRow) => {
    if (workView.failed) {
      return '상자 정보를 불러오지 못했습니다';
    }

    return ready ? splitBlockOf(row) : '상자 정보 확인 중';
  };

  const renderFunction = (group: HistoryGroup) => {
    if (!canSplit || !group.box) {
      return null;
    }

    if (group.rows.length < 2 && !group.box.otherOrders) {
      return null;
    }

    const head = { ...group.rows[0], box: group.box };
    const block = blockOf(head);

    return (
      <button
        type="button"
        className={LIST_LINK}
        disabled={block !== null}
        title={block ?? undefined}
        onClick={() =>
          setOpened({ kind: 'split', row: head, rows: group.rows })
        }
      >
        <b>÷</b> 나누기
      </button>
    );
  };

  const renderBody = () => {
    if (list.isInitialLoading) {
      return <p className="py-6 text-center">불러오고 있습니다.</p>;
    }

    if (list.listFailed) {
      return (
        <div className="flex items-center justify-center gap-2 py-6">
          <span>내역을 불러오지 못했습니다.</span>
          <button
            type="button"
            className={LIST_SMALL}
            onClick={() => void list.refetchList()}
          >
            다시 시도
          </button>
        </div>
      );
    }

    return (
      <>
        <table className={LIST_TABLE}>
          <thead>
            <tr>
              <th className="w-[7%]">주문일자</th>
              <th className="w-[10%]">판매처명·주문번호</th>
              <th className="w-[35%]">상품명(수량)</th>
              <th className="w-[6%]">주문자</th>
              <th className="w-[6%]">수령자</th>
              <th className="w-[21%]">주소</th>
              <th className="w-[6%]">우편번호</th>
              <th className="w-[6%]">기능</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) =>
              group.rows.map((row, index) => (
                <tr
                  key={row.workKey}
                  data-shaded={group.shaded}
                  className={cn(group.shaded && 'bg-[#f5f5f5]')}
                >
                  <td className="text-center whitespace-nowrap">
                    {format(new Date(row.orderDate), 'yyyy-MM-dd')}
                  </td>
                  <td>
                    <div>{channelNameOf(row)}</div>
                    <div>{row.orderNo}</div>
                  </td>
                  <td>
                    <div>
                      {row.productName} ({' '}
                      <span className="font-bold text-[#d9001b]">
                        {row.boxQuantity ?? '일부'}
                      </span>{' '}
                      )
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[#008000]">
                        {optionTextOf(row)}
                      </span>
                      <button
                        type="button"
                        className={LIST_MINI}
                        onClick={() => openInput(row)}
                      >
                        입력확인
                      </button>
                    </div>
                  </td>
                  <td className="text-center">{row.customerName}</td>
                  {index === 0 && (
                    <>
                      <td className="text-center" rowSpan={group.rows.length}>
                        {row.receiverName}
                      </td>
                      <td rowSpan={group.rows.length}>{row.address}</td>
                      <td className="text-center" rowSpan={group.rows.length}>
                        {row.postalCode}
                      </td>
                      <td className="text-center" rowSpan={group.rows.length}>
                        {renderFunction(group)}
                      </td>
                    </>
                  )}
                </tr>
              ))
            )}
            {groups.length === 0 && (
              <tr>
                <td colSpan={8} className="py-6 text-center">
                  이 날짜 주문이 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {list.pageCount > 1 && (
          <nav className="mt-3 flex justify-center gap-1">
            {Array.from({ length: list.pageCount }, (_, index) => (
              <button
                key={index}
                type="button"
                aria-current={index === page ? 'page' : undefined}
                className={cn(
                  LIST_SMALL,
                  index === page && 'border-[#025497] font-bold text-[#025497]'
                )}
                onClick={() => setPage(index)}
              >
                {index + 1}
              </button>
            ))}
          </nav>
        )}
      </>
    );
  };

  return (
    <section className="text-[12px] text-[#333]">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-bold">묶음정리 내역 검색</h2>
        <label className="flex items-center gap-1.5">
          판매처
          <select
            aria-label="판매처"
            className="h-6 rounded-[2px] border border-[#b6bec6] bg-white px-1 text-[12px]"
            value={channel}
            onChange={(event) => {
              setChannel(event.target.value);
              setPage(0);
            }}
          >
            <option value="">전체</option>
            {SALES_CHANNEL_SITE_OPTIONS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mb-3 flex border-t-2 border-b border-t-[#066d9b] border-b-[#dbdbdb]">
        <div className="flex w-[120px] items-center justify-center border-r border-[#dbdbdb] bg-[#f8f8f8] font-bold">
          주문일자
        </div>
        <div className="flex items-center gap-2 px-2 py-1">
          <input
            type="date"
            aria-label="내역 주문일자"
            className="h-6 rounded-[2px] border border-[#b6bec6] bg-white px-2 text-[12px]"
            value={draftDate}
            onChange={(event) => setDraftDate(event.target.value)}
          />
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={draftDate === ''}
            onClick={() => {
              setDate(draftDate);
              setPage(0);
            }}
          >
            검색
          </button>
        </div>
      </div>
      {renderBody()}
      {opened?.kind === 'input' && (
        <OrderInputDialog
          row={opened.row}
          rows={opened.rows}
          onClose={closeDialog}
        />
      )}
      {opened?.kind === 'split' && (
        <WholeBoxSplit
          row={opened.row}
          rows={opened.rows}
          onClose={closeDialog}
        />
      )}
    </section>
  );
}

/** 다른 날짜 주문과 묶인 상자도 셀메이트처럼 상자에 든 주문을 전부 보여 주고 나눈다 */
function WholeBoxSplit({
  row,
  rows,
  onClose,
}: {
  row: WorkRow;
  rows: WorkRow[];
  onClose: () => void;
}) {
  const box = row.box;
  const shown = new Set(rows.map((r) => r.orderId));
  const missing = (box?.orderIds ?? []).filter((id) => !shown.has(id));
  const others = useSalesOrderRows({ orderIds: missing, typeGroup: 'all' });
  const otherWork = useOrderWorkView(missing);
  const otherRows = useMemo(
    () =>
      buildWorkRows(others.data.items, otherWork.works).filter(
        (r) => r.box?.shipmentId === box?.shipmentId
      ),
    [others.data.items, otherWork.works, box?.shipmentId]
  );

  const [opened, setOpened] = useState<{
    row: WorkRow;
    rows: WorkRow[];
  } | null>(null);

  // 창을 연 뒤 목록을 다시 받아도(나누기 실패 뒤 갱신 등) 창을 닫았다 새로 열지 않는다
  if (opened === null) {
    if (missing.length > 0 && (others.listFailed || otherWork.failed)) {
      setOpened({ row, rows });
    } else if (
      missing.length === 0 ||
      (others.listSettled && otherWork.ready)
    ) {
      const all = [...rows, ...otherRows];
      const whole = mergedBoxOf(all);

      setOpened({
        row: {
          ...row,
          box: whole && { ...whole, otherOrders: !isWholeBox(whole) },
        },
        rows: all,
      });
    }

    return null;
  }

  return (
    <BoxSplitDialog row={opened.row} rows={opened.rows} onClose={onClose} />
  );
}
