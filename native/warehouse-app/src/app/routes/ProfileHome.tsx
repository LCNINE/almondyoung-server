import { isStationDevice } from '../station';
import { HandheldHome } from '../../profiles/handheld/HandheldHome';
import { StationHome } from '../../station/home/StationHome';

export function ProfileHome() {
  return isStationDevice() ? <StationHome /> : <HandheldHome />;
}
