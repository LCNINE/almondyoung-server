import { useSearch } from '@tanstack/react-router';
import { PutawayQueueScreen } from '../../domains/inbound/PutawayQueueScreen';
import { PutawayWork } from '../../station/inbound/PutawayWork';
import { isStationDevice } from '../station';

export function PutawayRoute() {
  const { all, skuId, originLocationId } = useSearch({
    from: '/_authed/putaway',
  });

  if (isStationDevice() && !all && !skuId && !originLocationId)
    return <PutawayWork />;

  return (
    <PutawayQueueScreen skuId={skuId} originLocationId={originLocationId} />
  );
}
