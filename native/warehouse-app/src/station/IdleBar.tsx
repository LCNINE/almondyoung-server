import { useEffect, useState, type ReactNode } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { PrinterSettings } from '../core/hardware/print/PrinterSettings';
import { SkuLabelSizeSetting } from '../domains/labels/SkuLabelSizeSetting';
import { cn } from '../core/design/cn';
import { BAR_TAB } from './BottomBar';
import { FeedbackProvider } from './feedback/FeedbackProvider';
import { SoundSettings } from './feedback/SoundSettings';
import { BarPanel } from './panels/BarPanel';
import { WORK_TABS } from './workTabs';

// ponytail: 띠 높이를 재지 않는다 — 로그인 전 띠는 한 줄이라 늘 같은 높이다
const PANEL_BOTTOM = 80;

/** 로그인 전·창고 고르기의 아래 띠. 일 자리는 비워 두고, 설정은 기기 설정만 연다. */
export function IdleBar({ settings }: { settings?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getVersion().then(
      (v) => live && setVersion(v),
      () => {}
    );

    return () => {
      live = false;
    };
  }, []);

  return (
    <>
      {open && (
        <BarPanel
          label="설정"
          bottom={PANEL_BOTTOM}
          onClose={() => setOpen(false)}
        >
          <div className="flex flex-col gap-4">
            {settings}
            <PrinterSettings slot="waybill" />
            <PrinterSettings slot="label" />
            <SkuLabelSizeSetting />
            <SoundSettings />
          </div>
        </BarPanel>
      )}
      <footer
        data-bottom-bar
        className="flex shrink-0 flex-wrap items-center gap-2 border-t border-black/[0.14] bg-white px-3.5 py-2.5"
      >
        <ul aria-label="작업" className="flex flex-wrap gap-0.5">
          {WORK_TABS.map((tab) => (
            <li
              key={tab.key}
              aria-disabled
              className={cn(BAR_TAB, 'font-medium text-[#6e6e73]')}
            >
              {tab.label}
            </li>
          ))}
        </ul>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {version && (
            <span className="text-sm text-[#6e6e73]">앱 {version}</span>
          )}
          <button
            type="button"
            data-bar-toggle
            aria-expanded={open}
            onClick={() => setOpen((now) => !now)}
            className={cn(
              BAR_TAB,
              'font-medium',
              open ? 'bg-black/[0.08]' : 'bg-transparent hover:bg-black/5'
            )}
          >
            설정
          </button>
        </div>
      </footer>
    </>
  );
}

/** 로그인 전·창고 고르기 화면의 틀: 위 왼쪽 이름, 가운데 560px 칸, 아래 띠. */
export function IdleFrame({
  children,
  settings,
}: {
  children: ReactNode;
  settings?: ReactNode;
}) {
  return (
    <div className="flex h-screen flex-col bg-[#eceef1] text-[#18181b]">
      <div className="px-7 pt-6 text-lg font-black tracking-[-0.3px]">
        LCNINE WMS
      </div>
      <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
        <div className="flex w-full max-w-[560px] flex-col gap-4">
          {children}
        </div>
      </main>
      <FeedbackProvider>
        <IdleBar settings={settings} />
      </FeedbackProvider>
    </div>
  );
}
