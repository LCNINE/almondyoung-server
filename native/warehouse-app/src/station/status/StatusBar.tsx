import { cn } from '../../core/design/cn';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { BoxChecks } from '../../core/operations/BoxCheckList';
import { useHostBoxChecks } from '../../core/operations/boxChecks';
import type { TabKey } from '../keys';
import type { StatusTone } from './statusBarItems';
import { useStationStatus } from './useStationStatus';

const DOT: Record<StatusTone, string> = {
  ok: 'bg-[#1E7A46]',
  bad: 'bg-[#C62828]',
  warn: 'bg-[#D99A00]',
  idle: 'bg-[#9AA0AC]',
};

/** 상태바 28px(스펙 §5.5). */
export function StatusBar({
  tab,
  prefs = localStoragePrefs,
}: {
  tab: TabKey | null;
  prefs?: DevicePrefs;
}) {
  useHostBoxChecks();
  const items = useStationStatus(tab, prefs);

  return (
    <footer
      aria-label="상태"
      className="flex h-7 shrink-0 items-center gap-[18px] border-t border-[#e4e4e7] bg-white px-[27px] text-[10px] text-[#71717a] print:hidden"
    >
      {items.map((item) =>
        item.id === 'batch' ? (
          <span key={item.id} className="ml-auto font-mono font-semibold">
            {item.label}
          </span>
        ) : item.id === 'unsent' ? (
          <span
            key={item.id}
            data-tone={item.tone}
            className="rounded bg-[#fff1d9] px-2 font-semibold text-[#9a681c]"
          >
            {item.label}
          </span>
        ) : (
          <span
            key={item.id}
            data-tone={item.tone}
            title={item.hint}
            className="flex items-center gap-1.5"
          >
            <span
              aria-hidden
              className={cn('h-2 w-2 rounded-full', DOT[item.tone])}
            />
            {item.label}
          </span>
        )
      )}
      <BoxChecks compact keys />
    </footer>
  );
}
