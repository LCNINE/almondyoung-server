import { useParams } from '@tanstack/react-router';
import { PoInspectionScreen } from '../../station/inbound/PoInspectionScreen';
import { PoReceiveWork } from '../../station/inbound/PoReceiveWork';
import { isStationDevice } from '../station';

export function PurchaseOrderReceiveRoute() {
  const { poId } = useParams({ strict: false });

  if (isStationDevice()) return <PoReceiveWork poId={poId ?? ''} />;

  return <PoInspectionScreen poId={poId ?? ''} layout="handheld" />;
}
