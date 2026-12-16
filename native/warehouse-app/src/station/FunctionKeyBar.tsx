import { useContext } from 'react';
import { cn } from '../core/design/cn';
import { ShellChromeContext } from '../core/design/shellChrome';
import {
  useKeyHints,
  useRegistryApi,
  useResolvedActions,
  useShownActions,
} from './ActionRegistry';
import { functionBarItems } from './actions';
import { Kbd } from './Kbd';
import { modalOpen } from './useStationKeys';

/** 기능키 바(스펙 §5.1). 마우스로 눌러도 같은 액션이 돈다 — 실행은 늘 최신 등록에서 꺼낸다. */
export function FunctionKeyBar() {
  const { mobile } = useContext(ShellChromeContext);
  const resolved = useResolvedActions();
  const api = useRegistryApi();
  const hints = useKeyHints();
  const shown = useShownActions();
  const items = functionBarItems(resolved, shown);

  if (mobile) {
    if (items.length === 0) return null;

    return (
      <div
        role="toolbar"
        aria-label="작업 버튼"
        className="flex shrink-0 flex-wrap gap-2 border-t border-[#e4e4e7] bg-white px-4 py-3 print:hidden"
      >
        {items.map((action) => (
          <button
            key={action.id}
            type="button"
            onClick={() => {
              if (modalOpen()) return;

              const dispatch = api?.resolveKey(action.key);
              if (dispatch?.kind === 'run') dispatch.action.run();
            }}
            className="h-[54px] min-w-[calc(50%-4px)] flex-1 rounded-[14px] border border-[#d4d4d8] bg-white px-3 text-base font-bold whitespace-nowrap text-[#18181b]"
          >
            {action.label}
          </button>
        ))}
      </div>
    );
  }

  if (items.length === 0 && hints.length === 0) return null;

  const escape = items.find((action) => action.key === 'Escape');
  const button = (action: (typeof items)[number]) => (
    <button
      key={action.id}
      type="button"
      onClick={() => {
        if (modalOpen()) return;

        const dispatch = api?.resolveKey(action.key);
        if (dispatch?.kind === 'run') dispatch.action.run();
      }}
      className={cn(
        'flex items-center gap-2 rounded-lg border border-[#e4e4e7] bg-white px-3 py-[9px] text-xs font-semibold whitespace-nowrap text-[#27272a] hover:bg-[#eff6ff]',
        action.key === 'Escape' && hints.length === 0 && 'ml-auto'
      )}
    >
      <Kbd tone="outline">{action.key === 'Escape' ? 'Esc' : action.key}</Kbd>
      {action.label}
    </button>
  );
  return (
    <div
      role="toolbar"
      aria-label="기능키"
      className="flex shrink-0 items-center gap-2 border-t border-[#e4e4e7] bg-white px-[26px] py-3 print:hidden"
    >
      {items.filter((action) => action !== escape).map(button)}
      {hints.length > 0 && (
        <div
          aria-label="키 안내"
          className="ml-auto flex items-center gap-4 text-[11px] text-[#71717a]"
        >
          {hints.map((hint) => (
            <span key={hint.keys} className="flex items-center gap-1.5">
              <Kbd tone="outline">{hint.keys}</Kbd>
              {hint.label}
            </span>
          ))}
        </div>
      )}
      {escape && button(escape)}
    </div>
  );
}
