import { useSearch } from '@tanstack/react-router';
import { PutawayQueueScreen } from '../../domains/inbound/PutawayQueueScreen';
import { PutawayWork } from '../../station/inbound/PutawayWork';

export function PutawayRoute() {
  const { all, skuId, originLocationId, from } = useSearch({
    from: '/_authed/putaway',
  });

  if (!all && !skuId && !originLocationId) return <PutawayWork />;

  return (
    <PutawayQueueScreen
      skuId={skuId}
      originLocationId={originLocationId}
      fromReturns={from === 'returns'}
    />
  );
}
