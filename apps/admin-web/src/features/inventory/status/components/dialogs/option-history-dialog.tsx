'use client';

import { useState } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_LINK,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  SectionTitle,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useSku,
  useUnshippedOrders,
  useUpdateSku,
} from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
  UnshippedOrderProgress,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { useOptionHistory } from '../../hooks/use-option-history';
import {
  moveMemo,
  stockMoves,
  TRANSITION_LABELS,
} from '../../utils/stock-moves';
import { dayText, numberText } from '../../utils/stock-row';
import { LoadError } from '../load-error';

const PROGRESS_LABELS: Record<UnshippedOrderProgress, string> = {
  not_boxed: '상자 생성 전',
  waiting: '검수 대기',
  inspecting: '검수 중',
  inspected: '검수 완료',
  recovery_required: '복구 필요',
};
const KST_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'short',
  timeStyle: 'short',
});
const HISTORY_PAGE = 20;
const FRESH = { refetchOnMount: 'always', networkMode: 'always' } as const;
const NUMBER = 'text-right whitespace-nowrap';

const count = (value: number) => `${numberText(value)} 개`;

const scrollHere = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: 'start' });

function Heads({ names }: { names: string[] }) {
  return (
    <thead>
      <tr>
        {names.map((name) => (
          <th key={name} scope="col">
            {name}
          </th>
        ))}
      </tr>
    </thead>
  );
}

const Empty = ({ text }: { text: string }) => (
  <p className="py-6 text-center">{text}</p>
);

export function OptionHistoryDialog({
  group,
  sku,
  listed = true,
  warehouse,
  showCost,
  at,
  onEdit,
  onClose,
}: {
  group: StockSummaryGroupDto;
  sku: StockSummaryGroupSkuDto;
  listed?: boolean;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  showCost: boolean;
  at?: 'unshipped';
  onEdit: () => void;
  onClose: () => void;
}) {
  const { canRun } = usePermissionCheck();
  const detail = useSku(sku.skuId, FRESH);
  const unshipped = useUnshippedOrders(sku.skuId, warehouse.id, FRESH);
  const history = useOptionHistory(sku.skuId, warehouse.id);
  const [shown, setShown] = useState(HISTORY_PAGE);

  const barcodes = detail.data?.barcodes ?? [];
  const barcode = barcodes.find((row) => row.isPrimary) ?? barcodes[0];
  const orders = unshipped.data?.items ?? [];
  const onHand = history.data?.onHand ?? null;
  const moves = stockMoves(history.data?.events ?? [], warehouse.id, onHand);

  const listedCount = (value: number | null) =>
    !listed || value === null ? '-' : count(value);

  const facts = [
    ['상품명', group.groupName],
    ['옵션명', detail.data?.name ?? sku.skuName],
    ['바코드번호', barcode?.barcode ?? '-'],
    [
      '공급처명',
      detail.data?.suppliers.map((supplier) => supplier.name).join(', ') || '-',
    ],
    ['위치', sku.shelfPosition ?? '-'],
  ];

  if (showCost) {
    facts.push([
      '원가',
      sku.unitCost === null ? '-' : `${numberText(sku.unitCost)}원`,
    ]);
  }

  return (
    <ListDialog
      title="옵션 내역"
      onClose={onClose}
      className="sm:max-w-[920px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={!canRun(useUpdateSku)}
            onClick={onEdit}
          >
            옵션 수정
          </button>
          <button type="button" className={LIST_BUTTON} onClick={onClose}>
            닫기
          </button>
        </>
      }
    >
      {detail.isError && (
        <LoadError
          title="옵션 정보를 불러오지 못했어요"
          error={detail.error}
          onRetry={() => void detail.refetch()}
        />
      )}
      <table aria-label="옵션사항" className={LIST_FORM_TABLE}>
        <tbody>
          {facts.map(([name, value]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <SectionTitle>재고</SectionTitle>
      <table aria-label="재고" className={LIST_TABLE}>
        <Heads names={['지정창고재고', '안정재고', '가입고 재고']} />
        <tbody>
          <tr>
            <td className={NUMBER}>{listedCount(sku.onHandQuantity)}</td>
            <td className={NUMBER}>{listedCount(sku.safetyStock)}</td>
            <td className={NUMBER}>-</td>
          </tr>
        </tbody>
      </table>

      <div ref={at === 'unshipped' ? scrollHere : undefined}>
        <SectionTitle>
          {`미발송 내역 · 가용재고 수량 ${listedCount(sku.onHandQuantity - sku.unshippedQuantity)}`}
        </SectionTitle>
      </div>
      {unshipped.isError && (
        <LoadError
          title="미발송 내역을 불러오지 못했어요"
          error={unshipped.error}
          onRetry={() => void unshipped.refetch()}
        />
      )}
      <table aria-label="미발송 내역" className={LIST_TABLE}>
        <Heads
          names={[
            '번호',
            '주문일자',
            '판매처',
            '주문번호',
            '주문자/수령인',
            '진행',
            '출고가능여부',
            '미발송수량',
          ]}
        />
        <tbody>
          {orders.map((order, index) => (
            <tr key={order.fulfillmentOrderItemId}>
              <td>{index + 1}</td>
              <td>{dayText(order.orderedAt)}</td>
              <td>{order.channelName ?? '-'}</td>
              <td>{order.orderNo ?? '-'}</td>
              <td>{order.customerName ?? '-'}</td>
              <td>{PROGRESS_LABELS[order.progress]}</td>
              <td>{order.canShip ? '가능' : '불가'}</td>
              <td className={NUMBER}>{count(order.remainingQuantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {unshipped.isPending && <Empty text="불러오는 중이에요" />}
      {unshipped.isSuccess && orders.length === 0 && (
        <Empty text="해당옵션이 매칭된 미발송 주문이 없습니다." />
      )}

      <SectionTitle>입출고 내역</SectionTitle>
      {history.isError && (
        <LoadError
          title="입출고 내역을 불러오지 못했어요"
          error={history.error}
          onRetry={() => void history.refetch()}
        />
      )}
      {history.isSuccess && onHand === null && moves.length > 0 && (
        <p className="mb-1.5">
          지금 재고를 확인하지 못해 당시재고를 계산하지 못했어요{' '}
          <button
            type="button"
            className={LIST_LINK}
            onClick={() => void history.refetch()}
          >
            다시 계산
          </button>
        </p>
      )}
      <table aria-label="입출고 내역" className={LIST_TABLE}>
        <Heads
          names={[
            '일자',
            '구분',
            '창고명',
            '작업구분',
            '메모',
            '입고수량',
            '출고수량',
            '당시재고',
          ]}
        />
        <tbody>
          {moves.slice(0, shown).map(({ event, change, left }) => (
            <tr key={event.id}>
              <td className="whitespace-nowrap">
                {KST_TIME.format(new Date(event.occurredAt))}
              </td>
              <td>{change > 0 ? '입고' : '출고'}</td>
              <td>{warehouse.name}</td>
              <td>{TRANSITION_LABELS[event.transitionType] ?? '기타'}</td>
              <td>{moveMemo(event)}</td>
              <td className={NUMBER}>{change > 0 ? count(change) : '-'}</td>
              <td className={NUMBER}>{change < 0 ? count(-change) : '-'}</td>
              <td className={NUMBER}>{left === null ? '-' : count(left)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {history.isPending && <Empty text="불러오는 중이에요" />}
      {history.isSuccess && moves.length === 0 && (
        <Empty text="해당옵션은 입출고된 내역이 없습니다." />
      )}
      {moves.length > shown && (
        <div className="mt-2 flex justify-center">
          <button
            type="button"
            className={LIST_SMALL}
            onClick={() => setShown(shown + HISTORY_PAGE)}
          >
            더 보기
          </button>
        </div>
      )}
    </ListDialog>
  );
}
