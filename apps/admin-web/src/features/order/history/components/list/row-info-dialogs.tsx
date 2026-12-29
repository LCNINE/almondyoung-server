'use client';

import { useState } from 'react';
import Link from 'next/link';
import dayjs from 'dayjs';
import { useCan } from '@/hooks/use-permission';
import { moveMemo } from '@/features/inventory/status/utils/stock-moves';
import { AttemptCarrierStatus } from '@/features/order/carrier-tracking/attempt-carrier-status';
import { useShipmentCarrierTracking } from '@/lib/services/orders/carrier-tracking';
import {
  useSku,
  useSkuStockSummary,
  useStockHistory,
  useUnshippedOrders,
} from '@/lib/services/inventory';
import type { StockHistoryDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import type { WorkRow } from '../../utils/work-rows';
import {
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog, SectionTitle } from './list-dialog';

const SOURCE_LABEL = (source: string | null) => {
  if (source === 'operator') {
    return '이 주문만 개별 지정';
  }

  return source === null ? '상품 매칭 (출고 전이라 바뀔 수 있음)' : '상품 매칭';
};

const WORK_LABEL: Record<string, string> = {
  RECEIVE: '입고',
  SHIP: '발송및출고',
  MOVE: '이동',
  MARK_DEFECT: '불량 지정',
  REWORK_GOOD: '양품화',
  SCRAP: '폐기',
  ADJUST_UP: '조정(증가)',
  ADJUST_DOWN: '조정(감소)',
  RETURN_RECEIVE: '반품 입고',
  RETURN_ACCEPT: '반품 양품',
  RETURN_REJECT: '반품 불량',
};

const HISTORY_PAGE = 20;

const won = (n: number | null | undefined) =>
  n == null ? '-' : `${n.toLocaleString()} 개`;

function StockSections({ skuId, row }: { skuId: string; row: WorkRow }) {
  const warehouseId = row.work?.warehouseId ?? '';
  const item = row.workLine?.items.find((i) => i.skuId === skuId);
  const [since] = useState(() =>
    dayjs().subtract(3, 'month').format('YYYY-MM-DD')
  );
  const sku = useSku(skuId);
  const summary = useSkuStockSummary(skuId);
  const unshipped = useUnshippedOrders(skuId, warehouseId);
  const history = useStockHistory({
    skuId,
    warehouseId: warehouseId || undefined,
    startDate: since,
  });
  const [folded, setFolded] = useState(false);
  const [shown, setShown] = useState(HISTORY_PAGE);
  const [kind, setKind] = useState('');
  const failed = [sku, summary, unshipped, history].filter((q) => q.isError);

  const moves = [...(history.data ?? [])]
    .reverse()
    .filter((e) => !kind || e.transitionType === kind);
  const kinds = [...new Set((history.data ?? []).map((e) => e.transitionType))];
  const isIn = (e: StockHistoryDto) =>
    !!e.toWarehouseId && e.toWarehouseId !== e.fromWarehouseId;
  const isOut = (e: StockHistoryDto) =>
    !!e.fromWarehouseId && e.toWarehouseId !== e.fromWarehouseId;
  const inbound = (e: StockHistoryDto) =>
    warehouseId ? isIn(e) && e.toWarehouseId === warehouseId : isIn(e);
  const outbound = (e: StockHistoryDto) =>
    warehouseId ? isOut(e) && e.fromWarehouseId === warehouseId : isOut(e);

  return (
    <>
      {failed.length > 0 && (
        <p role="alert" className="mb-2 text-[#c20000]">
          재고 정보 일부를 불러오지 못했습니다.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => failed.forEach((q) => void q.refetch())}
          >
            다시 시도
          </button>
        </p>
      )}

      <SectionTitle
        right={
          <Link href="/inventory/skus" target="_blank" className={LIST_SMALL}>
            재고상품 관리
          </Link>
        }
      >
        옵션사항
      </SectionTitle>
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>옵션코드</th>
            <td>{item?.skuCode ?? sku.data?.code ?? '-'}</td>
            <th>바코드번호</th>
            <td>
              {sku.data?.barcodes.map((b) => b.barcode).join(', ') || '-'}
            </td>
          </tr>
          <tr>
            <th>공급처명</th>
            <td>{sku.data?.suppliers.map((s) => s.name).join(', ') || '-'}</td>
            <th>사입상품명</th>
            <td>{sku.data?.businessProductName || '-'}</td>
          </tr>
          <tr>
            <th>상품명</th>
            <td>{item?.skuName ?? sku.data?.name ?? '-'}</td>
            <th>옵션명</th>
            <td>{sku.data?.optionKey || '단일상품'}</td>
          </tr>
          <tr>
            <th>구성 출처</th>
            <td>{SOURCE_LABEL(row.workLine?.compositionSource ?? null)}</td>
            <th>비고</th>
            <td>{sku.data?.memo2 || '-'}</td>
          </tr>
        </tbody>
      </table>

      <SectionTitle>재고</SectionTitle>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>지정창고재고</th>
            <th>전체 창고 재고</th>
            <th>전체 가용재고</th>
          </tr>
        </thead>
        <tbody>
          <tr className="text-center">
            <td>{won(item?.stockQty)}</td>
            <td>{won(summary.data?.totalRealQuantity)}</td>
            <td>{won(summary.data?.totalAvailableQuantity)}</td>
          </tr>
        </tbody>
      </table>

      <SectionTitle>
        미발송 내역
        <button
          type="button"
          className={LIST_SMALL}
          onClick={() => setFolded(!folded)}
        >
          {folded ? '펼치기' : '접어두기'}
        </button>
      </SectionTitle>
      {!folded && (
        <table className={LIST_TABLE}>
          <thead>
            <tr>
              <th className="w-[50px]">번호</th>
              <th>주문일자</th>
              <th>판매처</th>
              <th>주문번호</th>
              <th>주문자</th>
              <th>출고가능여부</th>
              <th>미발송수량</th>
            </tr>
          </thead>
          <tbody>
            {(unshipped.data?.items ?? []).map((order, i) => (
              <tr
                key={order.fulfillmentOrderItemId}
                className={cn(
                  'text-center',
                  order.salesOrderId === row.orderId && 'bg-[#eebfbf]'
                )}
              >
                <td>{i + 1}</td>
                <td>{dayjs(order.orderedAt).format('YYYY-MM-DD')}</td>
                <td>{order.channelName ?? '-'}</td>
                <td className="text-[#1d4f91]">{order.orderNo ?? '-'}</td>
                <td>{order.customerName ?? '-'}</td>
                <td
                  className={order.canShip ? 'text-[#00f]' : 'text-[#c20000]'}
                >
                  {order.canShip ? '출고가능' : '출고불가'}
                </td>
                <td>{won(order.remainingQuantity)}</td>
              </tr>
            ))}
            {!unshipped.data?.items.length && (
              <tr>
                <td colSpan={7} className="py-3 text-center">
                  {!warehouseId
                    ? '출고 창고가 정해지지 않음'
                    : unshipped.isLoading
                      ? '불러오는 중'
                      : '미발송 내역 없음'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      <SectionTitle>입출고 내역 (최근 3개월)</SectionTitle>
      <select
        aria-label="재고작업구분"
        className={`${LIST_INPUT} mb-2`}
        value={kind}
        onChange={(e) => {
          setKind(e.target.value);
          setShown(HISTORY_PAGE);
        }}
      >
        <option value="">전체</option>
        {kinds.map((k) => (
          <option key={k} value={k}>
            {WORK_LABEL[k] ?? k}
          </option>
        ))}
      </select>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>일자</th>
            <th>구분</th>
            <th>창고명</th>
            <th>작업구분</th>
            <th>입고수량</th>
            <th>출고수량</th>
            <th>사유</th>
          </tr>
        </thead>
        <tbody>
          {moves.slice(0, shown).map((e) => (
            <tr key={e.id} className="text-center">
              <td>{dayjs(e.occurredAt).format('YYYY-MM-DD HH:mm')}</td>
              <td>{inbound(e) ? '입고' : outbound(e) ? '출고' : '창고 내'}</td>
              <td>{row.work?.warehouseName ?? '-'}</td>
              <td>{WORK_LABEL[e.transitionType] ?? e.transitionType}</td>
              <td className="text-right">{won(inbound(e) ? e.quantity : 0)}</td>
              <td className="text-right">
                {won(outbound(e) ? e.quantity : 0)}
              </td>
              <td>{moveMemo(e)}</td>
            </tr>
          ))}
          {moves.length === 0 && (
            <tr>
              <td colSpan={7} className="py-3 text-center">
                {history.isLoading ? '불러오는 중' : '입출고 내역 없음'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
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
    </>
  );
}

/** 이 주문 줄에 적용된 재고의 상세 */
export function CompositionDialog({
  row,
  onClose,
}: {
  row: WorkRow;
  onClose: () => void;
}) {
  const items = row.workLine?.items ?? [];
  const [skuId, setSkuId] = useState(items[0]?.skuId ?? '');
  const read = useCan(['inventory.stock.read']);

  return (
    <ListDialog
      title="옵션 상세 내역"
      onClose={onClose}
      className="sm:max-w-[1000px]"
    >
      {items.length > 1 && (
        <select
          aria-label="재고 상품"
          className={`${LIST_INPUT} mb-1 w-full`}
          value={skuId}
          onChange={(e) => setSkuId(e.target.value)}
        >
          {items.map((item) => (
            <option key={item.skuId} value={item.skuId}>
              {item.skuName} (주문수량 x{item.qtyPerUnit})
            </option>
          ))}
        </select>
      )}
      {!skuId ? (
        <p className="py-6 text-center">매칭된 재고 상품 없음</p>
      ) : read.status === 'ready' && !read.allowed ? (
        <p className="py-6 text-center">재고 조회 권한이 없습니다.</p>
      ) : read.status === 'ready' ? (
        <StockSections key={skuId} skuId={skuId} row={row} />
      ) : null}
    </ListDialog>
  );
}

const HANJIN_TRACKING =
  'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=';

/** 택배사 조회 화면 주소. 아는 택배사만 */
export function carrierTrackingUrl(row: WorkRow): string | null {
  const waybill = row.box?.waybill;

  return waybill ? trackingUrlOf(waybill.carrier, waybill.trackingNo) : null;
}

export function trackingUrlOf(
  carrier: string,
  trackingNo: string | null | undefined
): string | null {
  return trackingNo && carrier === 'HANJIN'
    ? `${HANJIN_TRACKING}${encodeURIComponent(trackingNo)}`
    : null;
}

export function TrackingDialog({
  row,
  onClose,
}: {
  row: WorkRow;
  onClose: () => void;
}) {
  const shipmentId = row.box?.shipmentId ?? '';
  const read = useCan(['fulfillment.order.read']);
  const tracking = useShipmentCarrierTracking(
    shipmentId,
    shipmentId !== '' && read.status === 'ready' && read.allowed
  );
  const items = tracking.data?.items ?? [];

  return (
    <ListDialog title="배송추적" onClose={onClose} className="sm:max-w-[560px]">
      <p className="mb-2.5">
        송장번호 <b>{row.box?.waybill?.trackingNo ?? '-'}</b>
        {row.box?.waybill && ` (${row.box.waybill.carrier})`}
      </p>
      {read.status === 'ready' && !read.allowed ? (
        <p>배송추적 권한이 없습니다.</p>
      ) : tracking.isError ? (
        <p role="alert">
          배송 기록을 불러오지 못했습니다.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void tracking.refetch()}
          >
            다시 시도
          </button>
        </p>
      ) : tracking.isPending ? (
        <p>불러오는 중</p>
      ) : items.length === 0 ? (
        <p>아직 배송 추적 기록이 없습니다.</p>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <AttemptCarrierStatus
              key={item.dispatchAttemptId}
              shipmentId={shipmentId}
              attemptId={item.dispatchAttemptId}
            />
          ))}
        </div>
      )}
      {row.work?.fulfillmentOrderId && (
        <Link
          className="mt-3 inline-block text-[#1d4f91] underline"
          href={`/order/fulfillments/${row.work.fulfillmentOrderId}?shipmentId=${shipmentId}`}
        >
          상자 상세 보기
        </Link>
      )}
    </ListDialog>
  );
}
