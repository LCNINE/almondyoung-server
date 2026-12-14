import { useParams } from '@tanstack/react-router';
import { PurchaseOrderReceiveScreen } from '../../domains/inbound/PurchaseOrderReceiveScreen';
import { PoInspectionScreen } from '../../station/inbound/PoInspectionScreen';
import { isStationDevice } from '../station';

export function PurchaseOrderReceiveRoute() {
  const { poId } = useParams({ strict: false });

  return isStationDevice() ? (
    <PoInspectionScreen poId={poId ?? ''} />
  ) : (
    <PurchaseOrderReceiveScreen poId={poId ?? ''} />
  );
}
