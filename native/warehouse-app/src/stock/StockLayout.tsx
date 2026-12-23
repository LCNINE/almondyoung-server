import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { Select } from '../core/design/Select';
import { useHoldShell } from '../core/design/shellChrome';
import { useWarehouses } from '../domains/warehouse/useWarehouses';
import { useWorkerIdentity } from '../app/useWorkerIdentity';
import './stock.css';

export type IoMode = 'in' | 'out';

export function StockLayout({
  page,
  io,
  onOpenIo,
  onEscape,
  onWarehouse,
  locked = false,
  overlay,
  children,
}: {
  page: 'list' | 'log';
  io?: IoMode | null;
  onOpenIo?(mode: IoMode): void;
  /** 화면 안에서 Esc 를 먼저 쓰면 true. */
  onEscape?(): boolean;
  onWarehouse(): void;
  locked?: boolean;
  /** 화면 전체를 덮는 창. 있는 동안 메뉴와 본문을 막는다 */
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const { warehouseId, warehouseName, setWarehouse } = useWarehouse();
  const warehouses = useWarehouses().data ?? [];
  const worker = useWorkerIdentity();
  const workerName = worker.status === 'ready' ? worker.identity.name : null;
  const nav = (on: boolean) => (on ? 'nav on' : 'nav');
  const crumbGroup = page === 'list' && !io ? '재고 상품 관리' : '상품 입출고';
  const crumbPage =
    io === 'in'
      ? '상품 입고'
      : io === 'out'
        ? '상품 출고'
        : page === 'list'
          ? '재고 현황 목록'
          : '입출고 목록';

  useHoldShell(Boolean(overlay));

  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;

      event.preventDefault();
      if (!escapeRef.current?.()) void navigate({ to: '/' });
    };
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const openIo = (mode: IoMode) => {
    if (onOpenIo) onOpenIo(mode);
    else void navigate({ to: '/stock', search: { io: mode } });
  };

  return (
    <div className="stock-app">
      <nav
        className="side"
        aria-label="재고관리 메뉴"
        inert={Boolean(overlay) || undefined}
      >
        <button
          type="button"
          className="btn ghost"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => void navigate({ to: '/' })}
        >
          ← 메뉴 <span className="kbd">Esc</span>
        </button>
        <div className="stitle">재고관리</div>
        <div className="sgroup">재고 상품 관리</div>
        <button
          type="button"
          className={nav(page === 'list' && !io)}
          onClick={() => void navigate({ to: '/stock' })}
        >
          재고 현황 목록
        </button>
        <div className="sgroup">상품 입출고</div>
        <button
          type="button"
          className={nav(page === 'log')}
          onClick={() => void navigate({ to: '/stock/log' })}
        >
          입출고 목록
        </button>
        <button
          type="button"
          className={nav(io === 'in')}
          onClick={() => openIo('in')}
        >
          상품 입고
        </button>
        <button
          type="button"
          className={nav(io === 'out')}
          onClick={() => openIo('out')}
        >
          상품 출고
        </button>
        <span style={{ flex: 1 }} />
        <div className="muted" style={{ fontSize: 12, padding: '0 10px' }}>
          {[warehouseName, workerName].filter(Boolean).join(' · ')}
        </div>
      </nav>
      <main className="main" inert={Boolean(overlay) || undefined}>
        <div className="topline">
          <nav className="crumb" aria-label="현재 위치">
            <span>홈</span>
            <span>재고관리</span>
            <span>{crumbGroup}</span>
            <b aria-current="page">{crumbPage}</b>
          </nav>
          <span className="lbl">창고</span>
          <Select
            label="창고 바꾸기"
            value={warehouseId ?? ''}
            placeholder={warehouseName ?? ''}
            options={warehouses.map((w) => ({ value: w.id, name: w.name }))}
            disabled={locked || !warehouses.length}
            onChange={(id) => {
              const next = warehouses.find((w) => w.id === id);

              if (!next || id === warehouseId) return;

              setWarehouse({ id: next.id, name: next.name });
              onWarehouse();
            }}
          />
        </div>
        {children}
      </main>
      {overlay}
    </div>
  );
}
