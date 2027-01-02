import { useSearch } from '@tanstack/react-router';
import { InboundBoxesScreen } from '../../station/inbound/InboundBoxesScreen';

export function InboundBoxesRoute() {
  const { shipmentId, boxId } = useSearch({ from: '/_authed/inbound/boxes' });
  // 입고내역 링크가 상자를 정해 오면 대기를 건너뛰고 그 상자를 연다
  return (
    <InboundBoxesScreen
      initial={shipmentId && boxId ? { shipmentId, boxId } : undefined}
    />
  );
}
