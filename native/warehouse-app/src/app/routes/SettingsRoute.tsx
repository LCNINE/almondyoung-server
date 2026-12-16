import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useDeveloperMode } from '../../core/diagnostics/DeveloperModeProvider';
import { Button } from '../../core/design/Button';
import { cn } from '../../core/design/cn';
import { Link } from '@tanstack/react-router';
import { WarehouseDialog } from '../../domains/warehouse/WarehouseDialog';
import { ScreenHeader } from '../../core/design/ScreenHeader';
import { PrinterSettings } from '../../core/hardware/print/PrinterSettings';
import { SkuLabelSizeSetting } from '../../domains/labels/SkuLabelSizeSetting';
import { isStationDevice } from '../station';
import { useSession } from '../session-context';
import { SoundSettings } from '../../station/feedback/SoundSettings';
import { useUnresolvedWork } from '../../core/operations/workArea';
import { useWorkerIdentity } from '../useWorkerIdentity';
import { useWarehouse } from '../warehouse-context';

function Row({
  label,
  value,
  onClick,
  to,
}: {
  label: string;
  value?: ReactNode;
  onClick?: () => void;
  to?: '/station/command-sheet' | '/diagnostics';
}) {
  const body = (
    <>
      <span className="flex-1">{label}</span>
      {value !== undefined && (
        <span className="text-sm font-semibold text-[#52525b]">{value}</span>
      )}
      <ChevronRight
        className="h-4 w-4 text-[#a1a1aa]"
        strokeWidth={2}
        aria-hidden
      />
    </>
  );
  const className =
    'flex w-full items-center gap-3 border-t border-[#f1f2f4] bg-white px-[18px] py-4 text-left text-[15px] text-[#18181b] first:border-t-0';

  if (to) {
    return (
      <Link to={to} className={className}>
        {body}
      </Link>
    );
  }

  return (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
  );
}

export function SettingsRoute() {
  const developer = useDeveloperMode();
  const session = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [checking, setChecking] = useState(false);
  const [picking, setPicking] = useState(false);
  const worker = useWorkerIdentity();
  const { warehouseName } = useWarehouse();
  const unresolved = useUnresolvedWork();
  const needsWarning = unresolved.count > 0 || unresolved.unknown;

  const recheck = async () => {
    setChecking(true);
    try {
      await unresolved.recheck();
    } finally {
      setChecking(false);
    }
  };

  const signOut = async () => {
    setConfirming(false);
    setSigningOut(true);
    setSignOutFailed(false);

    try {
      await (session.signOut ?? session.logout)();
    } catch {
      setSignOutFailed(true);
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-4">
      {!isStationDevice() && <ScreenHeader title="내 정보" backTo="/" />}
      <div className="grid grid-cols-1 items-start gap-4 min-[901px]:grid-cols-2">
        <div className="flex flex-col gap-4">
          <section className="flex items-center gap-3.5 rounded-2xl border border-[#e3e6ea] bg-white p-5">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#eef2ff]">
              <svg
                viewBox="0 0 24 24"
                width="28"
                height="28"
                fill="none"
                stroke="#4f6bed"
                strokeWidth="2"
                aria-hidden
              >
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
              </svg>
            </span>
            <span>
              {worker.status === 'ready' && (
                <h2 className="text-lg font-extrabold text-[#18181b]">
                  {worker.identity.name}
                </h2>
              )}
              {worker.status === 'loading' && (
                <p className="text-sm text-[#71717a]">
                  작업자를 확인하고 있어요.
                </p>
              )}
              {worker.status === 'failed' && (
                <p className="text-sm text-[#71717a]">
                  작업자를 확인하지 못했어요.{' '}
                  <button
                    type="button"
                    className="font-medium text-[#2563eb] underline"
                    onClick={worker.retry}
                  >
                    다시 확인
                  </button>
                </p>
              )}
              <span className="text-[13px] text-[#71717a]">
                {isStationDevice() ? 'PC 스테이션' : '핸드헬드'} ·{' '}
                {warehouseName ?? '창고 미설정'}
              </span>
            </span>
          </section>

          <section className="overflow-hidden rounded-2xl border border-[#e3e6ea] bg-white">
            <Row
              label="작업 창고"
              value={warehouseName ?? '미설정'}
              onClick={() => setPicking(true)}
            />
            {isStationDevice() && (
              <Row label="명령 바코드 시트" to="/station/command-sheet" />
            )}
            <button
              type="button"
              role="switch"
              aria-checked={developer.enabled}
              aria-label="개발자 모드"
              onClick={() => void developer.toggle()}
              className="flex w-full items-center gap-3 border-t border-[#f1f2f4] bg-white px-[18px] py-4 text-left text-[15px] text-[#18181b]"
            >
              <span className="flex-1">개발자 모드</span>
              <span
                className={cn(
                  'text-sm font-semibold',
                  developer.enabled ? 'text-[#2563eb]' : 'text-[#a1a1aa]'
                )}
              >
                {developer.enabled ? '켜짐' : '꺼짐'}
              </span>
              <ChevronRight
                className="h-4 w-4 text-[#a1a1aa]"
                strokeWidth={2}
                aria-hidden
              />
            </button>
            {developer.enabled && (
              <Row label="개발자 진단 열기" to="/diagnostics" />
            )}
          </section>

          <button
            type="button"
            className="h-12 rounded-xl border border-[#e3e6ea] bg-white text-[15px] font-semibold text-[#dc2626] disabled:opacity-50"
            disabled={signingOut || (confirming && needsWarning)}
            onClick={() =>
              needsWarning ? setConfirming(true) : void signOut()
            }
          >
            로그아웃
          </button>
          {confirming && needsWarning && (
            <div
              role="alert"
              className="space-y-2 rounded-xl border border-[#e3e6ea] bg-white p-4 text-sm text-[#18181b]"
            >
              <p>
                {unresolved.count > 0
                  ? `처리 결과를 확인하지 못한 작업이 ${unresolved.count}건 있어요.`
                  : '이 기기에 남은 작업을 아직 확인하지 못했어요.'}{' '}
                로그아웃하면 이 계정으로 다시 로그인할 때까지 확인할 수 없어요.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={checking} onClick={() => void recheck()}>
                  처리 내역 확인
                </Button>
                <Button disabled={signingOut} onClick={() => void signOut()}>
                  그래도 로그아웃
                </Button>
                <Button onClick={() => setConfirming(false)}>취소</Button>
              </div>
            </div>
          )}
          {confirming && !needsWarning && (
            <p role="status" className="text-xs text-[#71717a]">
              남은 작업을 모두 확인했어요. 이제 로그아웃할 수 있어요.
            </p>
          )}
          {signOutFailed && (
            <p role="alert" className="text-xs text-[#dc2626]">
              로그아웃하지 못했어요. 다시 눌러 주세요.
            </p>
          )}
        </div>

        {isStationDevice() && (
          <section className="overflow-hidden rounded-2xl border border-[#e3e6ea] bg-white">
            <h2 className="border-b border-[#eceef1] px-[22px] py-4 text-base font-bold text-[#18181b]">
              이 PC 설정
            </h2>
            <div className="space-y-6 px-[22px] py-5">
              <PrinterSettings slot="waybill" />
              <PrinterSettings slot="label" />
              <SkuLabelSizeSetting />
              <SoundSettings />
            </div>
          </section>
        )}
      </div>
      {picking && (
        <WarehouseDialog
          station={isStationDevice()}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
