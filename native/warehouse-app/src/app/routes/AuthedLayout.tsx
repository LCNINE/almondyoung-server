import { useEffect } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useIsAuthenticated } from '../session-context';
import { useWarehouse } from '../warehouse-context';
import { useWorkerIdentity } from '../useWorkerIdentity';
import { touchLastWorker } from '../lastWorker';
import { isStationDevice } from '../station';
import { FeedbackProvider } from '../../station/feedback/FeedbackProvider';
import { StationShell } from '../../station/StationShell';
import { WarehouseGate } from '../../station/warehouse/WarehouseGate';

const FULL_SCREENS = ['/', '/ship', '/returns'];

export function AuthedLayout() {
  const authed = useIsAuthenticated();
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const worker = useWorkerIdentity();
  const path = useRouterState({ select: (state) => state.location.pathname });
  // beforeLoad gates entry; this effect handles a live logout / refresh
  // failure while an authenticated screen is already mounted.
  useEffect(() => {
    if (!authed) navigate({ to: '/login' });
  }, [authed, navigate]);

  const workerName = worker.status === 'ready' ? worker.identity.name : null;
  useEffect(() => {
    if (workerName === null) return;

    touchLastWorker(workerName);
    const timer = setInterval(() => touchLastWorker(workerName), 60_000);

    return () => clearInterval(timer);
  }, [workerName]);

  if (!warehouseId) return <WarehouseGate />;

  const station = isStationDevice();
  if (station && FULL_SCREENS.includes(path))
    return (
      <FeedbackProvider>
        <Outlet />
      </FeedbackProvider>
    );

  return <StationShell mobile={!station} />;
}
