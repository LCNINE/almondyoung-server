import { useCallback, useState } from 'react';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { cn } from '../../core/design/cn';
import {
  useHumanKeys,
  useScanObserver,
} from '../../core/hardware/scan/useScanner';
import { BarPanel } from '../panels/BarPanel';
import { AccountPanel } from './AccountPanel';

/** 창고와 로그인한 사람 이름이 적힌 단추 */
export function AccountButton({
  warehouseName,
  workerName,
  hasWarehouse = true,
  open,
  onToggle,
}: {
  warehouseName: string | null;
  workerName: string | null;
  hasWarehouse?: boolean;
  open: boolean;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      data-bar-toggle
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        'flex h-11 max-w-[340px] items-center gap-2 rounded-[10px] border-0 px-3 text-[15px] whitespace-nowrap text-[#1d1d1f] hover:bg-black/[0.06]',
        open ? 'bg-black/[0.06]' : 'bg-transparent'
      )}
    >
      <svg
        aria-hidden="true"
        className="shrink-0 text-[#6e6e73]"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      >
        <circle cx="12" cy="8" r="4" />
        <path d="M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6" />
      </svg>
      {hasWarehouse && (
        <>
          <span className="truncate text-[#48484a]">
            {warehouseName ?? '창고를 고르세요'}
          </span>{' '}
          <span
            aria-hidden="true"
            className="h-3.5 w-px shrink-0 bg-[#d2d2d7]"
          />
        </>
      )}
      <span className="truncate font-semibold">{workerName ?? '내 계정'}</span>
      <svg
        aria-hidden="true"
        className="shrink-0 text-[#6e6e73]"
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 4.5 6 7.5 9 4.5" />
      </svg>
    </button>
  );
}

const ignoreKeys = () => {};

export function AccountMenu({
  className,
  hasWarehouses = true,
  lockedText,
}: {
  /** 창이 열리는 자리 */
  className: string;
  hasWarehouses?: boolean;
  lockedText?: string;
}) {
  const { warehouseName } = useWarehouse();
  const worker = useWorkerIdentity();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useScanObserver(close);
  useHumanKeys(open ? ignoreKeys : null, { exclusive: true });

  return (
    <div className="relative">
      <AccountButton
        warehouseName={warehouseName}
        workerName={worker.status === 'ready' ? worker.identity.name : null}
        hasWarehouse={hasWarehouses}
        open={open}
        onToggle={() => setOpen((now) => !now)}
      />
      {open && (
        <BarPanel
          bare
          label="계정과 창고"
          className={cn('absolute w-80', className)}
          onClose={close}
        >
          <AccountPanel
            onGo={close}
            hasWarehouses={hasWarehouses}
            lockedText={lockedText}
          />
        </BarPanel>
      )}
    </div>
  );
}
