'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { ConsolidationSheet } from '@/features/order/fulfillments/detail/consolidation-sheet';
import type { PendingCommand } from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import {
  LIST_FORM_TABLE,
  LIST_LINK,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { CHANNEL } from '@/features/order/history/utils/channel-label';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useWarehouses } from '@/lib/services/inventory/queries';
import {
  getServerDenyMessage,
  useConsolidationBoard,
  useCreateShipmentConsolidation,
} from '@/lib/services/orders';
import type { ConsolidationBoardGroup } from '@/lib/types/dto/fulfillment';
import {
  boardRecipientName,
  boardRowAction,
  defaultWarehouseId,
  groupOrderNos,
  groupsOnDate,
  kstDateKey,
  mergeFailureMessage,
  planAutoMerge,
  planCountText,
  replaceResult,
  retryUnconfirmed,
  runBulkMerge,
  shipmentBadge,
  type BulkResult,
} from '../board-model';
import { HistorySection } from './history-section';
import { MergeProgress } from './merge-progress';

const MERGE_BUTTON =
  'h-10 rounded-[2px] border border-[#025497] bg-[#025497] px-5 text-[16px] font-bold text-white hover:bg-[#02467e] disabled:cursor-not-allowed disabled:border-[#a9bfd2] disabled:bg-[#a9bfd2]';
const FIELD =
  'h-6 rounded-[2px] border border-[#ccc] bg-white px-2.5 text-[11px] text-[#555] disabled:bg-[#eee]';

function channelText(group: ConsolidationBoardGroup): string {
  const codes = [
    ...new Set(group.shipments.flatMap((shipment) => shipment.salesChannels)),
  ];

  return codes.map((code) => CHANNEL[code] ?? code).join(', ');
}

function manualReason(group: ConsolidationBoardGroup): string {
  if (group.memoDiffers) {
    return '배송 메모가 서로 다름';
  }

  const blocked = group.shipments
    .map(shipmentBadge)
    .find((badge) => badge.tone === 'warn');

  return blocked?.label ?? '-';
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

export default function ConsolidationTemplate() {
  const { data: warehouses = [] } = useWarehouses();
  const { can, canRun, isPermissionLoading } = usePermissionCheck();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  // 출고 준비의 합치러 가기는 보던 창고를 ?warehouseId= 로 넘긴다
  const [pickedWarehouse, setPickedWarehouse] = useState(
    () => searchParams.get('warehouseId') ?? ''
  );
  const [orderDate, setOrderDate] = useState(() => kstDateKey(new Date()));
  // 직접 확인에서 연 합치기는 같은 묶음의 다른 상자를 미리 골라 둔다
  const [sheet, setSheet] = useState<{
    shipmentId: string;
    preselect: string[];
  } | null>(null);
  const [results, setResults] = useState<BulkResult[]>([]);
  const [running, setRunning] = useState(false);
  const [rechecking, setRechecking] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [progressOpen, setProgressOpen] = useState(false);

  // 없는 창고(옛 링크)를 받으면 기본 창고로 연다
  const warehouseId = warehouses.some(
    (warehouse) => warehouse.id === pickedWarehouse
  )
    ? pickedWarehouse
    : defaultWarehouseId(warehouses);
  const canRead = can(['fulfillment.shipment.read']);
  const canReadOrders = can(['order.order.read']);
  const canCreate = canRun(useCreateShipmentConsolidation);
  const board = useConsolidationBoard(canRead ? warehouseId : '');
  const create = useCreateShipmentConsolidation();

  const plan = planAutoMerge(
    groupsOnDate(board.data?.groups ?? [], orderDate),
    results
  );
  const unconfirmedCount = results.filter(
    (result) => result.status === 'unconfirmed'
  ).length;

  useEffect(() => {
    if (!running) {
      return;
    }

    window.addEventListener('beforeunload', warnBeforeLeaving);

    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [running]);

  const send = (command: PendingCommand) => create.mutateAsync(command);

  const reload = () =>
    Promise.all([
      board.refetch(),
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
    ]);

  // 보드를 다시 받는 중이거나 받지 못했으면 옛 목록으로 묶지 않는다
  const locked =
    running ||
    rechecking > 0 ||
    board.isFetching ||
    board.isPaused ||
    board.isError;

  const mergeAll = async () => {
    const targets = plan.mergeable;

    setRunning(true);
    setProgress({ done: 0, total: targets.length });
    setProgressOpen(true);

    try {
      const collected = await runBulkMerge(
        targets,
        send,
        mergeFailureMessage,
        (done, total) => setProgress({ done, total })
      );

      setResults((current) => [
        ...current.filter(
          (result) =>
            result.status === 'unconfirmed' &&
            !collected.some((next) => next.key === result.key)
        ),
        ...collected,
      ]);
    } finally {
      setRunning(false);
      await reload();
    }
  };

  const recheck = async (result: BulkResult) => {
    setRechecking((count) => count + 1);

    try {
      const next = await retryUnconfirmed(result, send, mergeFailureMessage);

      setResults((current) => replaceResult(current, next));
    } finally {
      setRechecking((count) => count - 1);
      await reload();
    }
  };

  const loadingText = !warehouseId
    ? '창고를 선택해 주세요.'
    : board.isLoading
      ? '묶을 주문을 불러오고 있습니다.'
      : board.isError
        ? getServerDenyMessage(board.error, '묶을 주문을 불러오지 못했습니다.')
        : null;

  return (
    <Container>
      <Header title="1-3 묶음정리" />
      <div className="flex flex-col gap-[18px] p-4 text-[12px] text-[#333]">
        <Notice tone="danger" title="주의사항">
          <NoticeLine>
            받는 분 · 전화번호 · 주소가 모두 같은 주문만 한 상자로 묶습니다.
            판매처가 달라도 묶습니다.
          </NoticeLine>
          <NoticeLine>
            배송 메모가 서로 다른 주문, 이미 송장이 나왔거나 작업이 시작된
            주문은 자동으로 묶지 않습니다. 아래 직접 확인에서 처리하세요.
          </NoticeLine>
          <NoticeLine>
            묶은 뒤에는 되돌리기가 아니라 나누기로 다시 상자를 나눕니다.
          </NoticeLine>
        </Notice>

        {unconfirmedCount > 0 && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[#ebccd1] bg-[#f2dede] px-[15px] py-2.5 font-bold text-[#a94442]"
          >
            <span>{`확인이 필요한 묶음이 ${unconfirmedCount}건 있습니다.`}</span>
            <button
              type="button"
              className={LIST_SMALL}
              onClick={() => setProgressOpen(true)}
            >
              결과 보기
            </button>
          </div>
        )}

        {!isPermissionLoading && !canRead && (
          <Notice tone="danger">
            <NoticeLine>묶을 주문을 볼 권한이 없습니다.</NoticeLine>
          </Notice>
        )}

        <section className="flex flex-col gap-2.5">
          <h2 className="text-[18px] font-bold">묶음정리 조건</h2>
          <table className={LIST_FORM_TABLE}>
            <tbody>
              <tr>
                <th>창고</th>
                <td>
                  <select
                    aria-label="창고"
                    className={FIELD}
                    value={warehouseId}
                    disabled={!canRead || running}
                    onChange={(event) => setPickedWarehouse(event.target.value)}
                  >
                    {warehouses.map((warehouse) => (
                      <option key={warehouse.id} value={warehouse.id}>
                        {warehouse.name}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
              <tr>
                <th>주문일자</th>
                <td>
                  <input
                    type="date"
                    aria-label="주문일자"
                    className={FIELD}
                    value={orderDate}
                    disabled={running}
                    onChange={(event) => {
                      if (event.target.value) {
                        setOrderDate(event.target.value);
                      }
                    }}
                  />
                </td>
              </tr>
              <tr>
                <th>묶음정리 방법</th>
                <td>
                  전체 판매처 주문건을 묶음정리 (판매처가 달라도 받는 분 ·
                  전화번호 · 주소가 같으면 합포)
                </td>
              </tr>
            </tbody>
          </table>
          {canCreate && (
            <div className="flex justify-center pt-3.5">
              <button
                type="button"
                className={MERGE_BUTTON}
                disabled={locked || plan.mergeable.length === 0}
                onClick={mergeAll}
              >
                묶음발송정리
              </button>
            </div>
          )}
          <p className="flex items-center justify-center gap-2 text-[#555]">
            {loadingText ?? planCountText(plan, orderDate)}
            {board.isError && (
              <button
                type="button"
                className={LIST_SMALL}
                disabled={board.isFetching}
                onClick={() => {
                  board.refetch();
                }}
              >
                다시 불러오기
              </button>
            )}
          </p>
        </section>

        {plan.manual.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <h2 className="text-[18px] font-bold">
              직접 확인{' '}
              <span className="text-[12px] font-normal text-[#555]">
                자동으로 묶지 않은 주문 {plan.manual.length}묶음
              </span>
            </h2>
            <table aria-label="직접 확인" className={LIST_TABLE}>
              <thead>
                <tr>
                  <th>
                    판매처명
                    <br />
                    주문번호
                  </th>
                  <th>수령자</th>
                  <th>묶지 않은 이유</th>
                  <th>기능</th>
                </tr>
              </thead>
              <tbody>
                {plan.manual.map((group) => (
                  <tr key={group.key} className="text-center">
                    <td>
                      <b>{channelText(group)}</b>
                      <br />
                      {groupOrderNos(group)}
                    </td>
                    <td>{boardRecipientName(group.recipientSnapshot)}</td>
                    <td>{manualReason(group)}</td>
                    <td>
                      {canCreate ? (
                        <button
                          type="button"
                          className={LIST_LINK}
                          onClick={() =>
                            setSheet({
                              shipmentId: group.shipments[0].shipmentId,
                              preselect: group.shipments
                                .slice(1)
                                .map((shipment) => shipment.shipmentId),
                            })
                          }
                        >
                          {boardRowAction(group) === 'merge'
                            ? '보고 합치기'
                            : '되돌리고 합치기'}
                        </button>
                      ) : (
                        '-'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {!isPermissionLoading &&
          (canReadOrders ? (
            <HistorySection key={orderDate} initialDate={orderDate} />
          ) : (
            <p className="text-[#999]">
              주문 내역을 볼 권한이 없어 묶음정리 내역은 보이지 않습니다.
            </p>
          ))}
      </div>

      {sheet && (
        <ConsolidationSheet
          shipmentId={sheet.shipmentId}
          preselect={sheet.preselect}
          warehouseId={warehouseId}
          open
          onOpenChange={(open) => {
            if (!open) {
              setSheet(null);
            }
          }}
          onRequested={() => {
            reload();
          }}
        />
      )}

      {progressOpen && (
        <MergeProgress
          done={progress.done}
          total={progress.total}
          running={running}
          results={results}
          canRetry={canCreate && rechecking === 0}
          onRetry={recheck}
          onClose={() => setProgressOpen(false)}
        />
      )}
    </Container>
  );
}
