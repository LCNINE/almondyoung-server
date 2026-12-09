'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import dayjs from 'dayjs';
import { Search } from 'lucide-react';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import {
  useSalesOrder,
  useSalesOrderAmendments,
  useSalesOrderShipmentOperations,
} from '@/lib/services/orders';
import type { OrderLineRow } from '../../hooks/use-order-rows';
import { filterWorkLogs, workLogsOf } from '../../utils/work-logs';
import {
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from './list-dialog';

const DAY = 'YYYY-MM-DD';

/** 작업기록 */
export function WorkLogDialog({
  order,
  onClose,
}: {
  order: Pick<OrderLineRow, 'orderId' | 'orderNo' | 'orderDate'>;
  onClose: () => void;
}) {
  const today = dayjs().format(DAY);
  const initial = {
    limit: 500,
    from: dayjs(order.orderDate).format(DAY),
    to: today,
  };
  const [draft, setDraft] = useState(initial);
  const [filter, setFilter] = useState(initial);
  const detail = useSalesOrder(order.orderId);
  const operations = useSalesOrderShipmentOperations(order.orderId);
  const amendments = useSalesOrderAmendments(order.orderId);
  const operatorName = useOperatorNames(
    (operations.data?.items ?? []).map((item) => item.operatorId)
  );
  const queries = [detail, operations, amendments];
  const reload = () => queries.forEach((q) => void q.refetch());

  // 방금 한 작업이 남아 있게 열 때마다 새로 읽는다
  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.orderId]);

  const failed = queries.filter((q) => q.isError);
  const loading = queries.some((q) => q.isLoading);
  const logs = filterWorkLogs(
    workLogsOf({
      orderDate: order.orderDate,
      timeline: detail.data?.businessTimeline ?? [],
      operations: operations.data?.items ?? [],
      amendments: amendments.data ?? [],
      operatorName,
    }),
    filter
  );

  return (
    <ListDialog
      title="작업로그"
      onClose={onClose}
      className="sm:max-w-[1000px]"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(draft);
          reload();
        }}
      >
        <table className={LIST_FORM_TABLE}>
          <tbody>
            <tr>
              <th>표시개수</th>
              <td>
                <select
                  aria-label="표시개수"
                  className={`${LIST_INPUT} w-[140px]`}
                  value={draft.limit}
                  onChange={(e) =>
                    setDraft({ ...draft, limit: Number(e.target.value) })
                  }
                >
                  {[20, 50, 100, 500].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
            <tr>
              <th>작업일시설정</th>
              <td>
                <div className="flex items-center gap-1">
                  <input
                    type="date"
                    aria-label="작업일 시작"
                    className={LIST_INPUT}
                    value={draft.from}
                    onChange={(e) =>
                      setDraft({ ...draft, from: e.target.value })
                    }
                  />
                  ~
                  <input
                    type="date"
                    aria-label="작업일 끝"
                    className={LIST_INPUT}
                    value={draft.to}
                    onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                  />
                  <button
                    type="button"
                    className={LIST_SMALL}
                    onClick={() =>
                      setDraft({ ...draft, from: today, to: today })
                    }
                  >
                    오늘
                  </button>
                </div>
              </td>
            </tr>
            <tr>
              <th>주문번호</th>
              <td>{order.orderNo}</td>
            </tr>
          </tbody>
        </table>
        <div className="my-4 flex justify-center">
          <button type="submit" className={LIST_BUTTON_PRIMARY}>
            <Search className="mr-1 size-4" />
            검색
          </button>
        </div>
      </form>

      {failed.length > 0 && (
        <p role="alert" className="mb-2 text-[#c20000]">
          작업 기록 일부를 불러오지 못했습니다.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => failed.forEach((q) => void q.refetch())}
          >
            다시 시도
          </button>
        </p>
      )}

      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th className="w-[160px]">작업일시</th>
            <th className="w-[170px]">주문번호</th>
            <th className="w-[130px]">작업위치</th>
            <th>작업내용</th>
            <th className="w-[80px]">구분</th>
            <th className="w-[100px]">작업자</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr key={log.key} className="text-center">
              <td>{dayjs(log.at).format('YYYY-MM-DD HH:mm:ss')}</td>
              <td>{order.orderNo}</td>
              <td>{log.place}</td>
              <td className="break-words">
                {log.text}
                {log.boxes.map((box) =>
                  box.href ? (
                    <Link
                      key={box.id}
                      href={box.href}
                      className="ml-1.5 text-[#1d4f91] underline"
                    >
                      상자 {box.id.slice(0, 8)}
                    </Link>
                  ) : (
                    <span key={box.id} className="ml-1.5 text-[#777]">
                      상자 {box.id.slice(0, 8)}
                    </span>
                  )
                )}
              </td>
              <td>{log.channel || '-'}</td>
              <td>{log.operator || '-'}</td>
            </tr>
          ))}
          {logs.length === 0 && (
            <tr>
              <td colSpan={6} className="py-6 text-center">
                {loading ? '불러오는 중' : '이 기간에 기록 없음'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ListDialog>
  );
}
