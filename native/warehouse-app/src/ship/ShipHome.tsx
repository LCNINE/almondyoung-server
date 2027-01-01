import { useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { useHumanKeys } from '../core/hardware/scan/useScanner';
import { loadFailed } from '../core/data/loadFailed';
import { useReceivingReturns } from '../domains/customer-returns/api';
import { newBatchSummary } from '../domains/outbound/batchStatus';
import { usePrintRequests } from '../domains/outbound/printRequests';
import { useOutboundBatches } from '../domains/outbound/queries';
import { usePutawayRows } from '../stock/putaway';
import { AccountMenu } from '../station/account/AccountMenu';
import './ship.css';

interface MenuItem {
  num: string;
  name: string;
  desc: string;
  to: '/ship' | '/stock' | '/stock/putaway' | '/returns';
}

const MENU: MenuItem[] = [
  {
    num: '1',
    name: '발송',
    desc: '송장을 찍고 상품을 찍어 내보내요',
    to: '/ship',
  },
  {
    num: '2',
    name: '입고',
    desc: '재고를 찾아 입고·출고·조정해요',
    to: '/stock',
  },
  {
    num: '3',
    name: '적치',
    desc: '선반에 안 넣은 물건을 넣어요',
    to: '/stock/putaway',
  },
  {
    num: '4',
    name: '반품',
    desc: '돌아온 상품을 찍어 입고해요',
    to: '/returns',
  },
];

const NOTHING_LEFT: Partial<Record<MenuItem['to'], string>> = {
  '/stock/putaway': '선반에 안 넣은 물건이 없어요',
  '/returns': '받을 반품이 없어요',
};

export function ShipHome() {
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const waiting: Partial<Record<MenuItem['to'], number>> = {
    '/stock/putaway': usePutawayRows(warehouseId).rows?.length,
    '/returns': useReceivingReturns(warehouseId ?? '', { q: '', barcode: '' })
      .data?.total,
  };
  const prints = usePrintRequests(warehouseId);
  const printNote = loadFailed(prints)
    ? 'CS 출력 요청을 확인하지 못했어요'
    : prints.data?.length
      ? `CS 출력 요청 ${prints.data.length.toLocaleString('ko-KR')}건`
      : null;
  const created = useOutboundBatches(warehouseId, 'created', 30_000);
  const newBatches = newBatchSummary(created.data).batches;
  const batchNote = loadFailed(created)
    ? '새 배치를 확인하지 못했어요'
    : newBatches > 0
      ? `새 배치 ${newBatches.toLocaleString('ko-KR')}개`
      : null;
  const shipNotes = [batchNote, printNote].filter((note) => note !== null);
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion, () => setVersion(null));
  }, []);

  const open = (item: MenuItem | undefined) => {
    if (item) void navigate({ to: item.to });
  };
  const openRef = useRef(open);
  openRef.current = open;

  useHumanKeys((key) => {
    const byNumber = MENU.find((item) => item.num === key);
    if (byNumber) openRef.current(byNumber);
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();

      const step = key === 'ArrowDown' ? 1 : -1;
      setSelected((i) => (i + step + MENU.length) % MENU.length);
    } else if (key === 'Enter') openRef.current(MENU[selectedRef.current]);
  });

  return (
    <div className="ship-page items-center justify-center">
      <div className="flex w-full max-w-[680px] flex-col gap-3">
        <div className="mb-1 flex items-baseline justify-between gap-3">
          <h1 className="m-0 text-[28px] font-bold tracking-[-0.02em]">
            무슨 일을 할까요?
          </h1>
          <span className="text-[15px] text-[#86868b]">
            숫자 또는 ↑↓ 후 Enter
          </span>
        </div>
        <nav aria-label="메뉴" className="flex flex-col gap-3">
          {MENU.map((item) => {
            const active = MENU[selected] === item;
            const left = waiting[item.to];
            const desc =
              (left === 0 ? NOTHING_LEFT[item.to] : undefined) ?? item.desc;

            return (
              <button
                key={item.num}
                type="button"
                aria-current={active || undefined}
                onClick={() => open(item)}
                className={`ship-card flex items-center gap-5 border-0 px-[22px] py-5 text-left ${
                  active
                    ? 'shadow-[0_0_0_2px_#007aff,0_8px_24px_rgb(0_0_0/0.08)]'
                    : ''
                }`}
              >
                <span className="flex size-[60px] items-center justify-center rounded-[13px] bg-gradient-to-b from-[#3a93ff] to-[#0a6cff] text-[28px] font-semibold text-white">
                  {item.num}
                </span>
                <span className="flex-1">
                  <span className="block text-[22px] font-semibold">
                    {item.name}
                  </span>
                  <span className="text-[15px] text-[#86868b]">{desc}</span>
                </span>
                {item.to === '/ship' && shipNotes.length > 0 && (
                  <span className="flex flex-col items-end text-[15px] font-semibold text-[#d70015]">
                    {shipNotes.map((note) => (
                      <span key={note}>{note}</span>
                    ))}
                  </span>
                )}
                {left !== undefined && (
                  <span className="text-[15px] text-[#86868b]">
                    <b className="text-[26px] text-[#1d1d1f]">
                      {left.toLocaleString('ko-KR')}
                    </b>
                    건
                  </span>
                )}
                <span className="text-[11px] font-medium text-[#86868b]">
                  Enter
                </span>
              </button>
            );
          })}
        </nav>
        <div
          className="-ml-3 flex items-center justify-between text-[14px] text-[#6e6e73]"
          // Enter 가 고른 메뉴까지 함께 열지 않게 한다.
          onKeyDown={(e) => e.key === 'Enter' && e.stopPropagation()}
        >
          <AccountMenu className="bottom-[52px] left-0" />
          <span>{version ? `앱 ${version}` : ''}</span>
        </div>
      </div>
    </div>
  );
}
