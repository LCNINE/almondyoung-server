import { useContext } from 'react';
import { cn } from '../core/design/cn';
import { ShellChromeContext } from '../core/design/shellChrome';
import {
  useRegistryApi,
  useResolvedActions,
  useShowActions,
} from './ActionRegistry';
import type { StationAction } from './actions';
import { modalOpen } from './useStationKeys';

const keyLabel = (action: StationAction) =>
  action.key === 'Escape' ? 'Esc' : action.key;

export function ScreenActions({
  ids,
  danger = [],
}: {
  ids: readonly string[];
  danger?: readonly string[];
}) {
  const { mobile } = useContext(ShellChromeContext);
  const resolved = useResolvedActions();
  const api = useRegistryApi();
  const byId = new Map(
    [...resolved.values()].map((action) => [action.id, action])
  );
  const pick = (list: readonly string[]) =>
    list.flatMap((id) => {
      const action = byId.get(id);

      return action ? [action] : [];
    });
  const plain = pick(ids);
  const risky = pick(danger);
  useShowActions(mobile ? [] : [...plain, ...risky].map((action) => action.id));

  const button = (action: StationAction, isDanger: boolean) => (
    <button
      key={action.id}
      type="button"
      disabled={!action.enabled}
      data-danger={isDanger ? 'true' : undefined}
      onClick={() => {
        if (modalOpen()) return;

        const dispatch = api?.resolveKey(action.key);

        if (dispatch?.kind === 'run') dispatch.action.run();
      }}
      className={cn(
        'flex items-center gap-2 rounded-[10px] border bg-white px-4 py-3 text-[15px] font-bold whitespace-nowrap disabled:opacity-40',
        isDanger
          ? 'ml-auto border-[#b91c1c] text-[#b91c1c]'
          : 'border-[#d4d4d8] text-[#18181b]'
      )}
    >
      {action.label}{' '}
      <span className="rounded border border-current px-1.5 text-xs font-semibold opacity-70">
        {keyLabel(action)}
      </span>
    </button>
  );

  if (mobile || (plain.length === 0 && risky.length === 0)) return null;

  return (
    <div className="flex flex-wrap items-center gap-2.5 print:hidden">
      {plain.map((action) => button(action, false))}
      {risky.map((action) => button(action, true))}
    </div>
  );
}
