import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { Wrench } from 'lucide-react';
import { useWarehouse } from '../app/warehouse-context';
import { useWorkerIdentity } from '../app/useWorkerIdentity';
import { cn } from '../core/design/cn';
import {
  ShellChromeContext,
  ShellHoldContext,
} from '../core/design/shellChrome';
import { useDeveloperMode } from '../core/diagnostics/DeveloperModeProvider';
import {
  useCommandScans,
  useScanObserver,
} from '../core/hardware/scan/useScanner';
import { BoxChecks } from '../core/operations/BoxCheckList';
import { useHostBoxChecks } from '../core/operations/boxChecks';
import {
  ActionRegistryProvider,
  useRegistryApi,
  useStationActions,
} from './ActionRegistry';
import { TAB_ACTION_PREFIX, type StationAction } from './actions';
import { parseCommand } from './commandCode';
import {
  FeedbackProvider,
  useFeedback,
  useFlash,
} from './feedback/FeedbackProvider';
import type { ToneSink } from './feedback/soundPlayer';
import { FunctionKeyBar } from './FunctionKeyBar';
import { BatchProgressProvider } from './status/batchProgress';
import { BottomBar, type BarPanelKey } from './BottomBar';
import { MobileTabBar, MobileTopRow } from './MobileTabBar';
import { AttentionPanel } from './panels/AttentionPanel';
import { BarPanel } from './panels/BarPanel';
import { MorePanel } from './panels/MorePanel';
import { AccountPanel } from './account/AccountPanel';
import { STATION_TABS } from './tabs';
import { useWorkCounts } from './work/useWorkCounts';
import { modalOpen, useStationKeyCapture } from './useStationKeys';

const STATION_CHROME = { hidesHomeBack: true, mobile: false };
const MOBILE_CHROME = { hidesHomeBack: true, mobile: true };

/**
 * 스테이션 셸(스펙 §5) — 탭 바 70px · (하위 탭) · 작업 영역 · 기능키 바 56px · 상태바 28px.
 * 라우트 레이아웃이다: 작업 화면은 <Outlet/> 으로 그 안에 그려진다.
 */
export function StationShell({
  sink,
  mobile = false,
}: {
  sink?: ToneSink | null;
  mobile?: boolean;
}) {
  return (
    <ActionRegistryProvider>
      <FeedbackProvider sink={sink}>
        <BatchProgressProvider>
          <ShellChromeContext.Provider
            value={mobile ? MOBILE_CHROME : STATION_CHROME}
          >
            <ShellFrame mobile={mobile} />
          </ShellChromeContext.Provider>
        </BatchProgressProvider>
      </FeedbackProvider>
    </ActionRegistryProvider>
  );
}

function ShellFrame({ mobile }: { mobile: boolean }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const { warehouseId, warehouseName } = useWarehouse();
  const worker = useWorkerIdentity();
  const workerName = worker.status === 'ready' ? worker.identity.name : null;
  const counts = useWorkCounts(warehouseId);
  const [panel, setPanel] = useState<BarPanelKey | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);

  const [holds, setHolds] = useState(0);
  const holdShell = useCallback(() => {
    setHolds((n) => n + 1);
    setPanel(null);

    return () => setHolds((n) => n - 1);
  }, []);

  const inert = holds > 0 || undefined;

  const barRef = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(64);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;

    const measure = () => setBarHeight(bar.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(measure);
    observer.observe(bar);

    return () => observer.disconnect();
  }, []);
  const developer = useDeveloperMode();
  const { signal, clearFlash } = useFeedback();
  const flash = useFlash();
  const registry = useRegistryApi();

  // 탭 전환(F1~F7)은 셸 자신의 액션이다(스펙 §5.2). 기능키 바는 id 접두어로 알아보고 뺀다
  const tabActions = useMemo<StationAction[]>(
    () =>
      STATION_TABS.map((t) => ({
        id: `${TAB_ACTION_PREFIX}${t.key}`,
        key: t.key,
        label: t.label,
        enabled: true,
        run: () => void navigate({ to: t.to }),
      })),
    [navigate]
  );
  useStationActions(tabActions);

  // 오류·완료 테두리는 탭을 옮기면 사라진다 — 스캔이 없는 화면에서 영영 남지 않게
  useEffect(() => clearFlash(), [pathname, clearFlash]);
  useEffect(() => setPanel(null), [pathname]);
  useScanObserver(closePanel);
  useHostBoxChecks();

  const reject = useCallback(() => signal('error'), [signal]);
  useStationKeyCapture(reject);

  useCommandScans(
    useCallback(
      (code: string) => {
        const command = parseCommand(code);
        if (panel !== null) {
          setPanel(null);

          if (command.kind === 'key' && command.key === 'Escape') {
            signal('command');
            return;
          }
        }

        if (command.kind === 'key') {
          // 키 명령은 그 키를 누른 것과 같다 — 열린 확인창 뒤의 화면 액션은 돌리지 않는다
          if (modalOpen()) {
            signal('error');
            return;
          }
          const dispatch = registry?.resolveKey(command.key);
          if (dispatch?.kind === 'run') {
            signal('command');
            dispatch.action.run();
            return;
          }
        } else if (command.kind === 'digit') {
          const handler = registry?.digitHandler();
          if (handler) {
            signal('command');
            handler(command.digit);
            return;
          }
        }
        // 모르는 명령·지금 꺼진 명령(스펙 §5.3)
        signal('error');
      },
      [registry, signal, panel]
    )
  );

  return (
    <div
      style={{ '--toast-bottom': `${barHeight + 16}px` } as CSSProperties}
      className="flex h-screen flex-col overflow-hidden bg-[#eceef1] text-[#18181b] print:h-auto print:overflow-visible print:bg-white"
    >
      {mobile && (
        <div className="contents" inert={inert}>
          <MobileTopRow
            warehouseName={warehouseName}
            attention={counts.attention?.length ?? null}
            open={panel}
            onToggle={(next) => setPanel((now) => (now === next ? null : next))}
          />
        </div>
      )}
      <main
        className={cn(
          'min-h-0 flex-1 overflow-y-auto print:overflow-visible print:p-0',
          mobile ? 'px-4 pt-3 pb-4' : 'px-6 pt-5 pb-4'
        )}
      >
        <ShellHoldContext.Provider value={holdShell}>
          <Outlet />
        </ShellHoldContext.Provider>
      </main>
      <div className="contents" inert={inert}>
        <FunctionKeyBar />
        {panel === 'attention' && (
          <BarPanel
            bare
            className="w-[400px]"
            label="먼저 볼 것"
            bottom={barHeight + 12}
            onClose={closePanel}
          >
            <AttentionPanel items={counts.attention} onGo={closePanel} />
          </BarPanel>
        )}
        {panel === 'more' && (
          <BarPanel
            bare
            label="더 보기"
            bottom={barHeight + 12}
            onClose={closePanel}
          >
            <MorePanel onGo={closePanel} />
          </BarPanel>
        )}
        {panel === 'settings' && (
          <BarPanel
            bare
            label="계정과 창고"
            bottom={barHeight + 12}
            onClose={closePanel}
          >
            <AccountPanel hasStation onGo={closePanel} />
            {developer.enabled && (
              <Link
                to="/diagnostics"
                onClick={closePanel}
                className="flex min-h-11 items-center gap-2 px-3 text-sm text-[#3f3f46]"
              >
                <Wrench className="h-4 w-4" aria-hidden />
                개발자 진단
              </Link>
            )}
          </BarPanel>
        )}
        {mobile ? (
          <MobileTabBar barRef={barRef} counts={counts} />
        ) : (
          <BottomBar
            barRef={barRef}
            counts={counts}
            open={panel}
            onToggle={(next) => setPanel((now) => (now === next ? null : next))}
            warehouseName={warehouseName}
            workerName={workerName}
            notice={<BoxChecks compact keys />}
          />
        )}
      </div>
      {flash !== null && !(flash === 'complete' && pathname === '/ship') && (
        <div
          aria-hidden
          data-flash={flash}
          className={cn(
            'pointer-events-none fixed inset-0 z-[90] border-[6px] print:hidden',
            flash === 'error'
              ? 'border-[#C62828]'
              : flash === 'attention'
                ? 'border-[#E0A100]'
                : 'border-[#1E7A46]'
          )}
        />
      )}
    </div>
  );
}
