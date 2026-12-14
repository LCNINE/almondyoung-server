import { ExpectedArrivalListScreen } from '../../domains/inbound/ExpectedArrivalListScreen';
import { InboundHome } from '../../station/inbound/InboundHome';
import { isStationDevice } from '../station';

export function InboundRoute() {
  return isStationDevice() ? <InboundHome /> : <ExpectedArrivalListScreen />;
}
