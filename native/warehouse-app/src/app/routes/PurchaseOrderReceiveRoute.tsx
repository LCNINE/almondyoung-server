import { useParams } from '@tanstack/react-router';
import { PoReceiveWork } from '../../station/inbound/PoReceiveWork';

export function PurchaseOrderReceiveRoute() {
  const { poId } = useParams({ strict: false });

  return <PoReceiveWork poId={poId ?? ''} />;
}
