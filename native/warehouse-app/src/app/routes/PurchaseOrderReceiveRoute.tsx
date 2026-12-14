import { useParams } from '@tanstack/react-router';
import { PoInspectionScreen } from '../../station/inbound/PoInspectionScreen';
import { isStationDevice } from '../station';

export function PurchaseOrderReceiveRoute() {
  const { poId } = useParams({ strict: false });

  return (
    <PoInspectionScreen
      poId={poId ?? ''}
      layout={isStationDevice() ? 'station' : 'handheld'}
    />
  );
}
