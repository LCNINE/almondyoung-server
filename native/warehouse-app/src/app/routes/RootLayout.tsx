import { Outlet } from '@tanstack/react-router';
import { App } from '../App';
import { isStationDevice } from '../station';
import { WorkNavigationBridge } from '../../core/operations/WorkBoundary';

export function RootLayout() {
  // 스테이션은 로그인 전에도 아래 띠가 창 전체를 쓴다. 핸드헬드는 그대로.
  const station = isStationDevice();
  if (station)
    return (
      <>
        <WorkNavigationBridge station />
        <Outlet />
      </>
    );
  return (
    <App>
      <WorkNavigationBridge station={station} />
      <Outlet />
    </App>
  );
}
