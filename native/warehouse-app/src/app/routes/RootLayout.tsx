import { Outlet } from '@tanstack/react-router';
import { App } from '../App';
import { useIsAuthenticated } from '../session-context';
import { isStationDevice } from '../station';
import { WorkNavigationBridge } from '../../core/operations/WorkBoundary';

export function RootLayout() {
  const authed = useIsAuthenticated();
  // 작업 셸은 창 전체를 쓴다. 스테이션은 로그인 전에도 아래 띠가 있다. 핸디의 로그인 화면만 머리 줄 틀 안이다.
  const station = isStationDevice();
  if (station || authed)
    return (
      <>
        <WorkNavigationBridge station={station} />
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
