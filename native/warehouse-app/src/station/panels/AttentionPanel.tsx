import type { AttentionItem } from '../work/workCounts';
import { PanelLink, PanelRow } from './rows';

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
  if (items === null)
    return (
      <p className="py-3 text-base text-[#3f3f46]">
        급한 일을 확인하지 못했어요
      </p>
    );

  if (items.length === 0)
    return <p className="py-3 text-base text-[#3f3f46]">먼저 볼 일이 없어요</p>;

  return (
    <ul>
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
        ) : (
          <PanelRow
            key={item.shipmentId}
            title={BOX_TITLE[item.kind]}
            sub={`송장 ${item.trackingNo} · 담아 둔 상품을 빼야 해요`}
            action={
              <PanelLink
                to="/outbound/withdraw/$shipmentId"
                params={{ shipmentId: item.shipmentId }}
                primary={i === 0}
                onGo={onGo}
              >
                빼러 가기
              </PanelLink>
            }
          />
        )
      )}
    </ul>
  );
}
