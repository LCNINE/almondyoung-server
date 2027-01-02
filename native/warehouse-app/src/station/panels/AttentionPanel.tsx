import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../../app/warehouse-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type { ShipmentByWaybill } from '../../domains/outbound/types';
import type { AttentionItem } from '../work/workCounts';
import { PanelButton, PanelLink, PanelRow } from './rows';

function WithdrawGo({
  trackingNo,
  primary,
  onGo,
  onFail,
}: {
  trackingNo: string;
  primary: boolean;
  onGo(): void;
  onFail(): void;
}) {
  const api = useApiClient();
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const qs = new URLSearchParams({ trackingNo });
    if (warehouseId) qs.set('warehouseId', warehouseId);

    try {
      const shipment = await api.request<ShipmentByWaybill>({
        path: `/shipments/by-waybill?${qs.toString()}`,
      });
      onGo();
      await navigate({
        to: '/outbound/withdraw/$shipmentId',
        params: { shipmentId: shipment.shipmentId },
        state: { shipment },
      });
    } catch {
      setBusy(false);
      onFail();
    }
  };

  return (
    <PanelButton primary={primary} disabled={busy} onClick={() => void go()}>
      빼러 가기
    </PanelButton>
  );
}

const BOX_TITLE = {
  cancel: '취소된 상자에서 상품 빼기',
  short: '결품 상자에서 상품 빼기',
};

export function AttentionPanel({
  items,
  onGo,
}: {
  items: AttentionItem[] | null;
  onGo(): void;
}) {
  const [failed, setFailed] = useState<string | null>(null);

  if (items === null)
    return (
      <p className="m-0 px-3 py-4 text-base">급한 일을 확인하지 못했어요</p>
    );

  if (items.length === 0)
    return <p className="m-0 px-3 py-4 text-base">먼저 볼 일이 없어요</p>;

  return (
    <ul className="px-3 [&>li:first-child]:border-t-0">
      {items.map((item, i) =>
        item.kind === 'refill' ? (
          <PanelRow
            key="refill"
            title={`모자란 상품 채우기 ${item.count}건`}
            sub="다른 선반에서 가져와 채워요"
            action={
              <PanelLink to="/outbound" primary={i === 0} onGo={onGo}>
                채우러 가기
              </PanelLink>
            }
          />
        ) : item.kind === 'print' ? (
          <PanelRow
            key="print"
            title={
              item.count === null
                ? 'CS 출력 요청을 확인하지 못했어요'
                : `CS 출력 요청 ${item.count}건`
            }
            sub={
              item.count === null
                ? '출고 화면에서 다시 확인해 주세요'
                : '송장을 다시 뽑아 달라고 했어요'
            }
            action={
              <PanelLink to="/outbound" primary={i === 0} onGo={onGo}>
                {item.count === null ? '확인하러 가기' : '뽑으러 가기'}
              </PanelLink>
            }
          />
        ) : (
          <PanelRow
            key={item.shipmentId}
            title={BOX_TITLE[item.kind]}
            sub={
              failed === item.shipmentId
                ? `송장 ${item.trackingNo} · 상자 정보를 불러오지 못했어요. 다시 눌러 주세요`
                : `송장 ${item.trackingNo} · 담아 둔 상품을 빼야 해요`
            }
            action={
              <WithdrawGo
                trackingNo={item.trackingNo}
                primary={i === 0}
                onGo={onGo}
                onFail={() => setFailed(item.shipmentId)}
              />
            }
          />
        )
      )}
    </ul>
  );
}
