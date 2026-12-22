import { Navigate } from '@tanstack/react-router';
import { ShipHome } from '../../ship/ShipHome';
import { isStationDevice } from '../station';

export function ProfileHome() {
  if (isStationDevice()) return <ShipHome />;

  return <Navigate to="/outbound" replace />;
}
