import { Navigate } from '@tanstack/react-router';
import { isStationDevice } from '../station';
import { HandheldHome } from '../../profiles/handheld/HandheldHome';

export function ProfileHome() {
  return isStationDevice() ? (
    <Navigate to="/outbound" replace />
  ) : (
    <HandheldHome />
  );
}
