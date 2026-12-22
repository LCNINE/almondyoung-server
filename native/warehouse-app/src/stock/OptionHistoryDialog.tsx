import { useWarehouse } from '../app/warehouse-context';
import {
  TIME_FORMAT,
  transitionLabel,
} from '../domains/inventory/StockHistoryPanel';
import {
  useSkuDetail,
  useSkuWarehouseStock,
  useSkuStockHistory,
} from '../domains/inventory/useSkuDetail';
import type { StockHistoryEvent } from '../domains/inventory/types';
import { eventReason, useUnshippedOrders } from './api';
import { SkeletonTableRows } from './Skeleton';
import { FormRow, StockWindow } from './StockWindow';
import type { StockGroup, StockSku } from './types';

const count = (n: number) => `${n.toLocaleString('ko-KR')} 개`;
const DAY = new Intl.DateTimeFormat('ko-KR', {
  month: '2-digit',
  day: '2-digit',
});

function change(event: StockHistoryEvent, warehouseId: string): number {
  const comesIn =
    event.toWarehouseId === warehouseId && event.toState === 'ON_HAND';
  const goesOut =
    event.fromWarehouseId === warehouseId && event.fromState === 'ON_HAND';

  if (comesIn && !goesOut) return event.quantity;
  if (goesOut && !comesIn) return -event.quantity;

  return 0;
}

function Table({
  label,
  cols,
  rows,
  empty,
  loading,
}: {
  label: string;
  cols: string[];
  rows: string[][];
  empty?: string;
  loading?: boolean;
}) {
  return (
    <div className="wbox">
      <table aria-label={label} aria-busy={loading}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading && <SkeletonTableRows cols={cols.length} rows={3} />}
          {rows.map((cells, i) => (
            <tr key={i}>
              {cells.map((cell, k) => (
                <td key={k}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!loading && rows.length === 0 && empty && (
        <div className="empty" style={{ padding: 26 }}>
          {empty}
        </div>
      )}
    </div>
  );
}

export function OptionHistoryDialog({
  group,
  sku,
  onClose,
  onEdit,
}: {
  group: StockGroup;
  sku: StockSku;
  onClose(): void;
  onEdit(): void;
}) {
  const { warehouseId, warehouseName } = useWarehouse();
  const wid = warehouseId ?? '';
  const detail = useSkuDetail(sku.skuId);
  const history = useSkuStockHistory(sku.skuId, warehouseId, true);
  const unshipped = useUnshippedOrders(sku.skuId, wid);
  const fresh = useSkuWarehouseStock(sku.skuId, warehouseId);
  const barcode =
    detail.data?.barcodes.find((b) => b.isPrimary)?.barcode ??
    detail.data?.barcodes[0]?.barcode ??
    '-';
  const orders = unshipped.data?.items ?? [];
  const free = sku.onHandQuantity - sku.unshippedQuantity;

  let left = fresh.data
    ? fresh.data.details
        .filter((d) => d.stockState === 'ON_HAND')
        .reduce((t, d) => t + d.quantity, 0)
    : sku.onHandQuantity;
  const moves = [...(history.data ?? [])].reverse().flatMap((event) => {
    const n = change(event, wid);

    if (n === 0) return [];

    const now = left;
    left -= n;

    return [
      [
        TIME_FORMAT.format(new Date(event.occurredAt)),
        n > 0 ? '입고' : '출고',
        warehouseName ?? '-',
        transitionLabel(event.transitionType),
        eventReason(event) ?? '-',
        n > 0 ? count(n) : '-',
        '-',
        n < 0 ? count(-n) : '-',
        '-',
        count(now),
      ],
    ];
  });

  return (
    <StockWindow
      title="옵션 내역"
      size="w3"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn dark" onClick={onEdit}>
            옵션 수정
          </button>
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
        </>
      }
    >
      <div className="wblock">
        <div className="wsub">옵션사항</div>
        <div className="wbox">
          <FormRow label="바코드번호">
            <span className="wval">{barcode}</span>
          </FormRow>
          <FormRow label="공급처명">
            <span className="wval">-</span>
          </FormRow>
          <FormRow label="상품명">
            <span className="wval">{group.groupName}</span>
          </FormRow>
          <FormRow label="옵션명">
            <span className="wval">{sku.skuName}</span>
          </FormRow>
          <FormRow label="위치">
            <span className="wval">{sku.shelfPosition ?? '-'}</span>
          </FormRow>
          <FormRow label="원가">
            <span className="wval">-</span>
          </FormRow>
          <FormRow label="비고">
            <span className="wval">-</span>
          </FormRow>
        </div>
      </div>
      <div className="wblock">
        <div className="wsub">재고</div>
        <Table
          label="재고"
          cols={['지정창고재고', '안정재고', '가입고 재고']}
          rows={[
            [
              count(sku.onHandQuantity),
              sku.safetyStock === null ? '-' : count(sku.safetyStock),
              '-',
            ],
          ]}
        />
      </div>
      <div className="wblock">
        <div className="wsub">미발송 내역 · 가용재고 수량 {count(free)}</div>
        <Table
          label="미발송 내역"
          cols={[
            '번호',
            '주문일자',
            '판매처',
            '주문번호',
            '주문자/수령인',
            '송장번호',
            '출고가능여부',
            '미발송수량',
          ]}
          rows={orders.map((o, i) => [
            String(i + 1),
            DAY.format(new Date(o.orderedAt)),
            o.channelName ?? '-',
            o.orderNo ?? '-',
            o.customerName ?? '-',
            '-',
            o.canShip ? '가능' : '불가',
            count(o.remainingQuantity),
          ])}
          loading={unshipped.isLoading}
          empty="해당옵션이 매칭된 미발송 주문이 없습니다."
        />
      </div>
      <div className="wblock">
        <div className="wsub">입출고 내역</div>
        <Table
          label="입출고 내역"
          cols={[
            '일자',
            '구분',
            '창고명',
            '입력구분',
            '작업구분',
            '입고수량',
            '입고금액',
            '출고수량',
            '출고금액',
            '당시재고',
          ]}
          rows={moves}
          loading={history.isLoading}
          empty="해당옵션은 입출고된 내역이 없습니다."
        />
      </div>
    </StockWindow>
  );
}
