import { useEffect, useState, type ReactNode } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { PrinterSettings } from '../core/hardware/print/PrinterSettings';
import { SkuLabelSizeSetting } from '../domains/labels/SkuLabelSizeSetting';
import { cn } from '../core/design/cn';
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
        className="flex shrink-0 flex-wrap items-center gap-2 bg-[#18181b] px-6 py-3 text-white"
      >
        <ul aria-label="작업" className="flex flex-wrap gap-2">
          {WORK_TABS.map((tab) => (
            <li
              key={tab.key}
              aria-disabled
              className="rounded-[10px] border border-dashed border-[#52525b] px-[18px] py-3 text-base font-bold text-[#a1a1aa]"
            >
              {tab.label}
            </li>
          ))}
        </ul>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {version && (
            <span className="text-sm text-[#d4d4d8]">앱 {version}</span>
          )}
          <button
            type="button"
            data-bar-toggle
            aria-expanded={open}
            onClick={() => setOpen((now) => !now)}
            className={cn(
              'rounded-[10px] border px-4 py-3 text-[15px] font-bold',
              open
                ? 'border-white bg-white text-[#18181b]'
                : 'border-[#52525b] bg-transparent text-white'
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
