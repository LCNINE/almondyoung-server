import { Select } from '../core/design/Select';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
import { useQueryClient } from '@tanstack/react-query';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { ApiError } from '../core/data/httpClient';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { errorMessage } from '../core/data/errorMessage';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { useSimpleInbound } from '../domains/inbound/mutations';
import {
  inboundToastDetail,
  SaveToast,
  useSaveToast,
} from '../domains/inbound/SaveToast';
import { scanIncrement } from '../domains/inbound/packingUnit';
import { useAdjustStock } from '../domains/inventory/useAdjustStock';
import { useSkuByBarcode } from '../domains/inventory/useSkuByBarcode';
import { useSystemLocations } from '../domains/inventory/useSkuDetail';
import type { SkuWarehouseStock } from '../domains/inventory/types';
import {
  SCANNED_INTO_QTY,
  StockError,
  pickAdjustLocation,
  refusalText,
  scannedIntoQty,
  stockErrorText,
  useRetryKeys,
  useStockGroups,
} from './api';
import { useAddToLabelQueue } from './labelQueue';
import { parseShelfCode, shelfText, withParticle } from './shelfCode';
import { ShelfField } from './ShelfField';
import { ShelfHelp } from './ShelfHelp';
import { findShelf, usualShelf, type Shelf } from './shelves';
import { UNSUPPORTED } from './StockMenus';
import { groupKey } from './StockRows';
import { useEscape } from './StockWindow';
import type { StockGroup, StockSku } from './types';

const count = (n: number) => n.toLocaleString('ko-KR');
const digits = (v: string) => v.replace(/[^0-9]/g, '');
export const IO_LABEL_QUEUE_KEY = 'almondwms.ioAddToLabelQueue';

const today = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

interface Line {
  skuId: string;
  name: string;
  quantity: number;
  memo: string;
  shelf?: Shelf;
  remember?: boolean;
}

interface Placed {
  text: string;
  shelf: Shelf | null;
}

interface Scan {
  code: string;
  quantity: string;
  memo: string;
  toQueue: boolean;
}

type Mistake =
  | { kind: 'no-qty' }
  | { kind: 'scanned-qty' }
  | { kind: 'shelf'; skuId: string };

const USUAL_UNREAD = '정해진 선반을 읽지 못해 입고하지 않았어요.';

const COLUMN_WIDTHS = {
  in: ['13%', '19%', '19%', '7%', '12%', '9%', '12%', '9%'],
  out: ['14%', '11%', '21%', '10%', '12%', '10%', '12%', '10%'],
};

const isRefused = (err: unknown) =>
  err instanceof ApiError && err.outcome === 'rejected';

function inboundDetail(lines: Line[], oneLeft: string) {
  const what = inboundToastDetail(lines);
  const left = lines.filter((l) => !l.shelf).length;

  if (lines.length === 1)
    return lines[0].shelf
      ? `${what} → ${lines[0].shelf.code}`
      : `${what} 입고 · ${oneLeft}`;

  return left
    ? `${what} 입고 · ${left}건은 아직 선반에 안 넣었어요`
    : `${what} 입고`;
}

export function IoDialog({
  mode,
  group: initial,
  onClose,
  onHistory,
  onOpenQueue,
  prefs = localStoragePrefs,
}: {
  mode: 'in' | 'out';
  group?: StockGroup;
  onClose(): void;
  onHistory(group: StockGroup, sku: StockSku): void;
  onOpenQueue(): void;
  prefs?: DevicePrefs;
}) {
  const io = mode === 'out' ? '출고' : '입고';
  const api = useApiClient();
  const qc = useQueryClient();
  const { warehouseId, warehouseName } = useWarehouse();
  const system = useSystemLocations(warehouseId);
  const inbound = useSimpleInbound();
  const adjust = useAdjustStock();
  const byBarcode = useSkuByBarcode();
  const addToQueue = useAddToLabelQueue();
  const [queuePref, setQueuePref] = useState(() =>
    prefs.get(IO_LABEL_QUEUE_KEY)
  );
  const [queueNote, setQueueNote] = useState('');
  const [tab, setTab] = useState<'each' | 'bar'>('each');
  // 고른 적이 없으면 바코드가 없는 새 물건을 받는 개별입고에서만 켠다.
  const toQueue = queuePref
    ? queuePref === '1'
    : mode === 'in' && tab === 'each';
  const [group, setGroup] = useState(initial);
  const [find, setFind] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [memo, setMemo] = useState('');
  const [barQty, setBarQty] = useState('1');
  const [bar, setBar] = useState('');
  const { toast, show } = useSaveToast();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const retry = useRetryKeys();
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const permissions = useWorkPermissions();
  const canCreateShelf = permissions.data?.createShelf === true;
  const [placed, setPlaced] = useState<Record<string, Placed>>({});
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const box = useRef<HTMLElement>(null);
  const scans = useRef<Scan[]>([]);
  const unclearShelves = useRef(new Map<string, Shelf | undefined>());

  useEscape(onClose);

  useEffect(() => {
    if (mistake)
      box.current
        ?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
        ?.focus();
  }, [mistake]);

  const found = useStockGroups(
    asked && warehouseId
      ? { warehouseId, search: asked, queue: [], page: 1, limit: 20 }
      : null
  );
  const shown = group;

  const placedOf = (s: StockSku): Placed => {
    const usual = usualShelf(s);

    return placed[s.skuId] ?? { text: usual?.code ?? '', shelf: usual };
  };

  const place = (skuId: string, next: Placed) => {
    setPlaced((p) => ({ ...p, [skuId]: next }));
    setMistake((m) => (m?.kind === 'shelf' && m.skuId === skuId ? null : m));
  };

  const isWrongQty = (skuId: string) => {
    const typed = qty[skuId] ?? '';

    if (mistake?.kind === 'scanned-qty') return scannedIntoQty(typed);

    return (
      mistake?.kind === 'no-qty' &&
      !Object.values(qty).some((v) => Number(v) > 0)
    );
  };

  const refuse = (detail: string, wrong: Mistake) => {
    setErr('');
    setMistake(wrong);
    show({ kind: 'warn', detail });
  };

  const applied = (skuId: string, delta: number, remembered?: Shelf) => {
    setGroup(
      (g) =>
        g && {
          ...g,
          skus: g.skus.map((x) =>
            x.skuId === skuId
              ? {
                  ...x,
                  onHandQuantity: x.onHandQuantity + delta,
                  ...(remembered && {
                    usualShelfId: remembered.id,
                    usualShelfCode: remembered.code,
                    canRememberUsual: false,
                  }),
                }
              : x
          ),
        }
    );
    setQty((q) => {
      const { [skuId]: _, ...rest } = q;

      return rest;
    });
    setPlaced((p) => {
      const { [skuId]: _, ...rest } = p;

      return rest;
    });
  };

  const toggleQueue = (on: boolean) => {
    const next = on ? '1' : '0';

    prefs.set(IO_LABEL_QUEUE_KEY, next);
    setQueuePref(next);
  };

  const queue = (done: Line[], on = toQueue) => {
    const items = done
      .filter((l) => l.quantity > 0)
      .map((l) => ({
        skuId: l.skuId,
        copies: Math.min(l.quantity, LABEL_MAX_COPIES),
        received: true,
      }));

    if (!on || !items.length) return;

    addToQueue
      .mutateAsync(items)
      .catch(() => setQueueNote(`${io}는 됐는데 인쇄대기에 못 넣었어요`));
  };

  const sendOnce = async <T extends object>(
    body: T,
    send: (input: T & { idempotencyKey: string }) => Promise<unknown>
  ) => {
    try {
      await send({ ...body, idempotencyKey: retry.keyFor(body) });
    } catch (err) {
      if (isRefused(err)) retry.done(body);

      throw err;
    }

    retry.done(body);
  };

  const receive = async (
    lines: Line[],
    { oneLeft, on }: { oneLeft: string; on?: boolean }
  ) => {
    if (!warehouseId) return;

    await sendOnce(
      {
        warehouseId,
        items: lines.map((l) => ({
          skuId: l.skuId,
          quantity: l.quantity,
          ...(l.shelf && { locationId: l.shelf.id }),
          ...(l.shelf && l.remember && { rememberAsUsual: true }),
          ...(l.memo && { memo: l.memo }),
        })),
      },
      inbound.mutateAsync
    );
    for (const l of lines)
      applied(l.skuId, l.quantity, l.remember ? l.shelf : undefined);
    queue(lines, on);
    void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    setErr('');
    setMistake(null);
    show({ kind: 'ok', detail: inboundDetail(lines, oneLeft) });
  };

  const write = async (lines: Line[]) => {
    if (!warehouseId) return;

    const baseId = system.data?.items.find(
      (l) => l.systemRole === 'inbound_default'
    )?.id;
    const planned = [];

    for (const l of lines) {
      const stock = await api.request<SkuWarehouseStock>({
        path: `/inventory/stocks/sku/${encodeURIComponent(l.skuId)}/warehouse/${encodeURIComponent(warehouseId)}`,
      });
      const onHand = stock.details
        .filter((d) => d.stockState === 'ON_HAND')
        .reduce((t, d) => t + d.quantity, 0);
      const at = pickAdjustLocation(stock.details, baseId);

      if (l.quantity > onHand)
        throw new StockError(`${l.name} 재고가 ${count(onHand)}개뿐이에요`);
      if ('error' in at) throw new StockError(`${l.name}: ${at.error}`);
      planned.push({ l, locationId: at.locationId });
    }

    try {
      for (const { l, locationId } of planned) {
        const body = {
          skuId: l.skuId,
          warehouseId,
          locationId,
          delta: -l.quantity,
          reason: l.memo ? `출고 · ${l.memo}` : '출고',
        };
        await sendOnce(body, adjust.mutateAsync);
        applied(l.skuId, -l.quantity);
        queue([l]);
      }
    } finally {
      void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    }
    void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    setErr('');
    show({
      kind: 'shipped',
      detail: inboundToastDetail(lines),
    });
  };

  const run = async (go: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setBusy(true);
    setQueueNote('');
    try {
      await go();
    } catch (e) {
      setErr(mode === 'in' ? refusalText(e, [400]) : stockErrorText(e));
    } finally {
      running.current = false;
      setBusy(false);

      if (scans.current.length) void run(receiveScans);
    }
  };

  const receiveTyped = async (typed: StockSku[]) => {
    if (!warehouseId) return;
    if (!typed.length)
      return refuse('입고수량을 넣어 주세요', { kind: 'no-qty' });
    if (typed.some((s) => scannedIntoQty(qty[s.skuId] ?? '')))
      return refuse(SCANNED_INTO_QTY, { kind: 'scanned-qty' });

    const lines: Line[] = [];

    for (const s of typed) {
      const { skuId, skuName } = s;
      const { text, shelf } = placedOf(s);
      const wrong: Mistake = { kind: 'shelf', skuId };
      const at =
        shelf ?? (text.trim() ? await findShelf(api, warehouseId, text) : null);

      if (!at && text.trim())
        return refuse(
          `없는 위치예요 ${parseShelfCode(text) ?? shelfText(text)} · ${canCreateShelf ? '위치 칸에서 고르거나 새로 만들어 주세요' : '관리자에게 요청해 주세요'}`,
          wrong
        );
      if (!at && usualShelf(s))
        return refuse(
          `${withParticle(skuName, '을', '를')} 넣을 선반을 골라 주세요`,
          wrong
        );

      lines.push({
        skuId,
        name: skuName,
        quantity: Number(qty[skuId]),
        memo: memo.trim(),
        shelf: at ?? undefined,
        remember: at !== null && s.canRememberUsual,
      });
    }

    await receive(lines, { oneLeft: '아직 선반에 안 넣었어요' });
  };

  const save = () =>
    run(async () => {
      if (!shown) return;

      const typed = shown.skus.filter((s) => Number(qty[s.skuId] || 0) > 0);

      if (mode === 'in') return receiveTyped(typed);
      if (!typed.length) return setErr(`${io}수량을 넣어 주세요`);
      if (typed.some((s) => (qty[s.skuId] ?? '').length >= 8))
        return setErr(SCANNED_INTO_QTY);

      await write(
        typed.map((s) => ({
          skuId: s.skuId,
          name: s.skuName,
          quantity: Number(qty[s.skuId]),
          memo: memo.trim(),
        }))
      );
    });

  const readUsualShelf = async (skuId: string) => {
    const stock = await api
      .request<SkuWarehouseStock>({
        path: `/inventory/stocks/sku/${encodeURIComponent(skuId)}/warehouse/${encodeURIComponent(warehouseId ?? '')}`,
      })
      .catch((e: unknown) => {
        throw new StockError(`${USUAL_UNREAD} ${errorMessage(e)}`);
      });
    const { usualShelfId, usualShelfCode = null } = stock;

    if (usualShelfId === undefined)
      throw new StockError(`${USUAL_UNREAD} 관리자에게 문의해 주세요`);

    return usualShelf({ usualShelfId, usualShelfCode }) ?? undefined;
  };

  const receiveScan = async (scanned: Scan) => {
    const { code } = scanned;
    const n = Number(scanned.quantity);

    if (scannedIntoQty(scanned.quantity))
      throw new StockError(SCANNED_INTO_QTY);
    if (!(n > 0)) throw new StockError('수량을 넣어 주세요');

    const [hit] = await byBarcode.mutateAsync(code);

    if (!hit) throw new StockError(`등록되지 않은 바코드예요 ${code}`);

    const line = {
      skuId: hit.id,
      name: hit.name,
      quantity: n * scanIncrement(hit, code),
      memo: scanned.memo,
    };
    // 결과를 모르는 입고를 다시 찍으면 그때의 선반으로 보낸다 — 본문이 달라지면 두 번 들어간다.
    const asked = JSON.stringify([warehouseId, line]);
    const shelf = unclearShelves.current.has(asked)
      ? unclearShelves.current.get(asked)
      : await readUsualShelf(hit.id);
    unclearShelves.current.set(asked, shelf);

    try {
      await receive([{ ...line, shelf }], {
        oneLeft: '정해진 선반이 없어 적치에 남겼어요',
        on: scanned.toQueue,
      });
    } catch (e) {
      if (isRefused(e)) unclearShelves.current.delete(asked);

      throw e;
    }

    unclearShelves.current.delete(asked);
  };

  const receiveScans = async () => {
    const failed: string[] = [];

    for (let next = scans.current.shift(); next; next = scans.current.shift()) {
      try {
        await receiveScan(next);
      } catch (e) {
        failed.push(refusalText(e, [400]));

        if (!(e instanceof StockError) && !isRefused(e)) {
          const rest = scans.current.splice(0).map((s) => s.code);

          if (rest.length)
            failed.push(
              `뒤에 찍은 ${rest.join(', ')} 는 입고하지 않았어요. 다시 찍어 주세요`
            );
        }
      }

      setErr(failed.join(' · '));
    }
  };

  const scan = () => {
    const code = bar.trim();
    setBar('');

    if (!code) return;
    if (mode === 'in') {
      scans.current.push({
        code,
        quantity: barQty,
        memo: memo.trim(),
        toQueue,
      });

      return run(receiveScans);
    }
    if (running.current)
      return setErr(
        `앞 바코드를 처리하는 중이에요. ${code} 를 다시 찍어 주세요`
      );

    return run(async () => {
      const n = Number(barQty);

      if (scannedIntoQty(barQty)) return setErr(SCANNED_INTO_QTY);
      if (!(n > 0)) return setErr('수량을 넣어 주세요');

      const [hit] = await byBarcode.mutateAsync(code);

      if (!hit) return setErr(`등록되지 않은 바코드예요 ${code}`);

      await write([
        {
          skuId: hit.id,
          name: hit.name,
          quantity: n * scanIncrement(hit, code),
          memo: memo.trim(),
        },
      ]);
    });
  };

  const enter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;

    e.preventDefault();
    go();
  };

  const move = (i: number) => (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      inputs.current[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else enter(() => void save())(e);
  };

  const tabCls = (on: boolean) => (on ? 'tab on' : 'tab');

  const widths = COLUMN_WIDTHS[mode];
  const table = shown && (
    <table>
      <thead>
        <tr>
          <th scope="col" style={{ width: widths[0] }}>
            바코드번호
          </th>
          <th scope="col" style={{ width: widths[1] }}>
            위치
            {mode === 'in' && <ShelfHelp />}
          </th>
          <th scope="col" style={{ width: widths[2] }}>
            옵션이름
          </th>
          <th scope="col" className="n" style={{ width: widths[3] }}>
            원가
          </th>
          <th scope="col" className="n" style={{ width: widths[4] }}>
            창고별현재재고
          </th>
          <th scope="col" className="n" style={{ width: widths[5] }}>
            현재재고
          </th>
          <th scope="col" className="n" style={{ width: widths[6] }}>
            {io}수량
          </th>
          <th scope="col" className="n" style={{ width: widths[7] }}>
            {io} 후
          </th>
        </tr>
      </thead>
      <tbody>
        {shown.skus.map((s, i) => {
          const n = Number(qty[s.skuId] || 0);

          return (
            <tr key={s.skuId}>
              <td className="code">{s.barcodes[0] ?? '-'}</td>
              {mode === 'in' ? (
                <td>
                  <ShelfField
                    sku={s}
                    warehouseId={warehouseId}
                    label={`${s.skuName} 위치`}
                    value={placedOf(s).shelf}
                    text={placedOf(s).text}
                    invalid={
                      mistake?.kind === 'shelf' && mistake.skuId === s.skuId
                    }
                    canCreate={canCreateShelf}
                    onText={(text) => place(s.skuId, { text, shelf: null })}
                    onPick={(shelf) =>
                      place(s.skuId, { text: shelf.code, shelf })
                    }
                    onDone={() => inputs.current[i]?.focus()}
                  />
                </td>
              ) : (
                <td className="loc">{s.shelfPosition ?? '-'}</td>
              )}
              <td>
                <span className="pname">{s.skuName}</span>{' '}
                <button
                  type="button"
                  className="tl"
                  onClick={() => onHistory(shown, s)}
                >
                  내역
                </button>
              </td>
              <td className="n">-</td>
              <td className="n">{count(s.onHandQuantity)} 개</td>
              <td className="n">{count(s.onHandQuantity)} 개</td>
              <td className="n">
                <input
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  className="qty"
                  inputMode="numeric"
                  placeholder="0"
                  aria-label={`${s.skuName} ${io}수량`}
                  aria-invalid={isWrongQty(s.skuId) || undefined}
                  value={qty[s.skuId] ?? ''}
                  onChange={(e) =>
                    setQty({
                      ...qty,
                      [s.skuId]: digits(e.target.value),
                    })
                  }
                  onKeyDown={move(i)}
                />
              </td>
              <td className="n" style={{ fontWeight: 600 }}>
                {n ? count(s.onHandQuantity + (mode === 'out' ? -n : n)) : '-'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  const submit = (
    <button
      type="button"
      className="btn lg dark"
      style={{ minWidth: 180, justifyContent: 'center' }}
      disabled={busy}
      onClick={() => void save()}
    >
      {io}하기
    </button>
  );

  return (
    <div className="dim">
      <section
        ref={box}
        className="popbox"
        role="dialog"
        aria-modal="true"
        aria-label={`상품 ${io}`}
      >
        <div className="pophead">
          <h2>상품 {io}</h2>
          <button type="button" className="btn" onClick={onClose}>
            닫기 <span className="kbd">Esc</span>
          </button>
        </div>
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'each'}
            className={tabCls(tab === 'each')}
            onClick={() => setTab('each')}
          >
            개별{io}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bar'}
            className={tabCls(tab === 'bar')}
            onClick={() => setTab('bar')}
          >
            바코드{io}
          </button>
        </div>
        <section className="card">
          {tab === 'each' && (
            <>
              <div className="frow">
                <div className="fl">상품명</div>
                <div className="fc">
                  <input
                    className="field"
                    style={{ width: 380 }}
                    aria-label="상품명"
                    placeholder="상품명을 넣고 Enter"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    onKeyDown={enter(() => setAsked(find.trim()))}
                  />
                  <button
                    type="button"
                    className="btn dark"
                    onClick={() => setAsked(find.trim())}
                  >
                    상품검색
                  </button>
                  <button type="button" className="btn" onClick={onOpenQueue}>
                    바코드 인쇄대기 목록
                  </button>
                </div>
              </div>
              {asked && found.data && (
                <div className="frow">
                  <div className="fl">검색 결과</div>
                  <div className="fc">
                    {found.data.data.length === 0 && (
                      <span className="lbl">찾는 상품이 없어요</span>
                    )}
                    {found.data.data.map((g) => (
                      <button
                        key={groupKey(g)}
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setGroup(g);
                          setAsked(null);
                          setQty({});
                          setPlaced({});
                          setMistake(null);
                        }}
                      >
                        {g.groupName}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          <div className="frow">
            <div className="fl">{io}일자</div>
            <div className="fc">
              <input
                className="field"
                style={{ width: 112 }}
                aria-label="작업일자"
                value={today()}
                readOnly
              />
              <span className="lbl">창고</span>
              <b>{warehouseName ?? '-'}</b>
              <Select
                label="차수"
                value="1차"
                options={['1차']}
                onChange={() => {}}
                disabled
                title={UNSUPPORTED}
              />
              <label className="chk" style={{ marginLeft: 10 }}>
                <input
                  type="checkbox"
                  aria-label="바코드 인쇄대기 추가"
                  checked={toQueue}
                  onChange={(e) => toggleQueue(e.target.checked)}
                />
                바코드 인쇄대기 추가
              </label>
            </div>
          </div>
          <div className="frow">
            <div className="fl">작업메모</div>
            <div className="fc">
              <input
                className="field"
                style={{ width: 380 }}
                aria-label="작업메모"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
              />
              <span className="lbl" style={{ marginLeft: 10 }}>
                작업처리여부
              </span>
              <Select
                label="작업처리여부"
                value="미지정"
                options={['미지정']}
                onChange={() => {}}
                disabled
                title={UNSUPPORTED}
              />
            </div>
          </div>
          {tab === 'bar' && (
            <>
              <div className="frow">
                <div className="fl">{io}수량</div>
                <div className="fc">
                  <input
                    className="qty"
                    aria-label="수량"
                    inputMode="numeric"
                    value={barQty}
                    onChange={(e) => setBarQty(digits(e.target.value))}
                  />
                  <span className="lbl">찍을 때마다 이 수량만큼 {io}돼요</span>
                </div>
              </div>
              <div className="frow">
                <div className="fl">바코드 번호</div>
                <div className="fc">
                  <input
                    className="field"
                    style={{ width: 380 }}
                    aria-label="바코드 번호"
                    placeholder="상품 바코드를 찍어 주세요"
                    autoFocus
                    value={bar}
                    onChange={(e) => setBar(e.target.value)}
                    onKeyDown={enter(() => void scan())}
                  />
                  {mode === 'in' && (
                    <span className="lbl">
                      바코드가 붙은 상품만 찍어 주세요. 없으면 개별입고로 해
                      주세요
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
        {err && (
          <div className="errline" role="alert">
            {err}
          </div>
        )}
        {queueNote && (
          <div className="errline" role="alert">
            {queueNote}
          </div>
        )}
        <SaveToast toast={toast} />
        {tab === 'each' && (
          <>
            <div className="pline">
              <span className="lbl">상품명</span>
              <b>{shown?.groupName ?? '-'}</b>
              <span className="lbl" style={{ marginLeft: 14 }}>
                공급처명
              </span>
              <span>-</span>
              <span className="lbl" style={{ marginLeft: 14 }}>
                상품설명
              </span>
              <span>-</span>
            </div>
            <section
              className={mode === 'in' ? 'card grow1 ioin' : 'card grow1'}
            >
              {shown && mode === 'in' ? (
                <>
                  <div className="scroll">{table}</div>
                  <div className="iofoot">{submit}</div>
                </>
              ) : shown ? (
                <>
                  {table}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8,
                      padding: 20,
                    }}
                  >
                    {submit}
                    <span className="lbl">↑↓ 옵션 이동 · Enter {io}</span>
                  </div>
                </>
              ) : (
                <div className="empty">상품명을 검색해 주세요</div>
              )}
            </section>
          </>
        )}
      </section>
    </div>
  );
}
