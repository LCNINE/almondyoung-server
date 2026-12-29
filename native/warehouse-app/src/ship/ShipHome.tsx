import { useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { useHumanKeys } from '../core/hardware/scan/useScanner';
import { usePutawayRows } from '../stock/putaway';
import { AccountMenu } from '../station/account/AccountMenu';
import './ship.css';

interface MenuItem {
  num: string;
  name: string;
  desc: string;
  to?: '/ship' | '/stock' | '/stock/putaway';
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
  { num: '4', name: '반품', desc: '아직 준비 중이에요' },
];

const ENABLED = MENU.filter((item) => item.to);

export function ShipHome() {
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const waiting = usePutawayRows(warehouseId).rows?.length;
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion, () => setVersion(null));
  }, []);

  const open = (item: MenuItem | undefined) => {
    if (item?.to) void navigate({ to: item.to });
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
      setSelected((i) => (i + step + ENABLED.length) % ENABLED.length);
    } else if (key === 'Enter') openRef.current(ENABLED[selectedRef.current]);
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
            const active = item.to !== undefined && ENABLED[selected] === item;
            const isPutaway = item.to === '/stock/putaway';
            const desc =
              isPutaway && waiting === 0
                ? '선반에 안 넣은 물건이 없어요'
                : item.desc;

            return item.to ? (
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
                {isPutaway && waiting !== undefined && (
                  <span className="text-[15px] text-[#86868b]">
                    <b className="text-[26px] text-[#1d1d1f]">
                      {waiting.toLocaleString('ko-KR')}
                    </b>
                    건
                  </span>
                )}
                <span className="text-[11px] font-medium text-[#86868b]">
                  Enter
                </span>
              </button>
            ) : (
              <div
                key={item.num}
                aria-disabled="true"
                className="flex items-center gap-5 px-[22px] py-[18px]"
              >
                <span className="flex size-[60px] items-center justify-center rounded-[13px] bg-white text-[28px] font-semibold text-[#b0b0b5]">
                  {item.num}
                </span>
                <span className="flex-1">
                  <span className="block text-[22px] font-semibold text-[#86868b]">
                    {item.name}
                  </span>
                  <span className="text-[15px] text-[#86868b]">
                    {item.desc}
                  </span>
                </span>
              </div>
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
