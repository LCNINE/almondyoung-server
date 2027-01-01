import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { ApiError } from '../core/data/httpClient';
import { useScanner } from '../core/hardware/scan/useScanner';
import { useWorkRuntime } from '../core/operations/OperationContext';
import { WorkBlockedError } from '../core/operations/operationStore';
import {
  pendingWorkSummary,
  workSummary,
} from '../core/operations/pendingWork';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { usePutawayBatch, useUndoPutaway } from '../domains/inbound/mutations';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import { useSkuWarehouseStock } from '../domains/inventory/useSkuDetail';
import { refusalText, stockErrorText } from './api';
import type { QueueReceipt } from './labelQueue';
import { readOccupiedShelf, type Occupant } from './occupants';
import { OccupiedShelfDialog, type Displaced } from './OccupiedShelfDialog';
import {
  nameOf,
  PUTAWAY_BATCH_PATH,
  PUTAWAY_MAX_LINES,
  PUTAWAY_UNDO_PATH,
  usePutawayRows,
  type PutawayRow,
} from './putaway';
import { ShelfField } from './ShelfField';
import { unknownShelfText, type Placed, type Shelf } from './shelves';
import { useEscape } from './StockWindow';
import './stock.css';

const count = (n: number) => n.toLocaleString('ko-KR');
const NOTHING_PLACED: Placed = { text: '', shelf: null };
const STILL_SENDING = '선반에 넣는 중이에요. 끝나면 닫아 주세요';

/** 방금 넣은 선반을 스캐너가 또 읽은 것으로 보는 시간 */
const REPEAT_MS = 3000;
/** 안내 뒤 이만큼 지나야 일부러 다시 찍은 것으로 본다 */
const CONFIRM_MS = 700;

interface Part {
  key: string;
  lines: PutawayRow['lines'];
}

/** 선반 한 번에 보낸 적치. 결과를 모르면 멈춘 묶음(at)을 같은 본문과 키로 다시 보내고 나머지를 잇는다 */
interface Sent {
  row: PutawayRow;
  shelf: Shelf;
  parts: Part[];
  at: number;
  /** 넣기 전에 옮길 원래 상품들. 첫 묶음에 함께 보낸다 */
  displaced: Displaced[];
}

/** 넣으려는 선반에 다른 상품이 있어 어떻게 할지 묻는 중 */
interface Asking {
  row: PutawayRow;
  shelf: Shelf;
  others: Occupant[];
  error: string;
  turn: number;
}

/** 저절로 다음 상품으로 넘어가기 직전에 넣은 선반 */
interface JustPut {
  shelfId: string;
  at: number;
  askedAt?: number;
}

function partsOf(lines: PutawayRow['lines']): Part[] {
  const parts: Part[] = [];

  for (let i = 0; i < lines.length; i += PUTAWAY_MAX_LINES)
    parts.push({
      key: crypto.randomUUID(),
      lines: lines.slice(i, i + PUTAWAY_MAX_LINES),
    });

  return parts;
}

const totalOf = (parts: Part[]) =>
  parts.flatMap((p) => p.lines).reduce((t, l) => t + l.quantity, 0);

const summaryOf = ({ row, parts, at }: Sent) =>
  workSummary([{ name: row.name, quantity: totalOf([parts[at]]) }]);

const asideText = ({ item, to }: Displaced) =>
  item.quantity
    ? `${nameOf(item)} ${count(item.quantity)}개는 ${to.code} 선반으로 옮겼어요`
    : `${nameOf(item)} 자리는 ${to.code} 선반으로 바꿨어요`;

const movedText = (left: number) =>
  `작업 창고가 바뀌어 멈췄어요. 남은 수량은 ${count(left)}개예요. 적치를 닫고 다시 열어 주세요`;

const isOpen = (row: PutawayRow) => row.lines.length > 0;

function blockedNote({ reason, quantity }: PutawayRow['blocked'][number]) {
  return quantity > 0
    ? `${count(quantity)}개는 넣을 수 없어요. ${reason}`
    : reason;
}

function hintOf(row: PutawayRow, shelf: Shelf | null) {
  if (shelf) return `Enter 를 누르면 ${shelf.code} 에 넣어요`;
  if (row.usualCode) return '다른 선반에 넣어도 정해진 선반은 그대로예요';

  return row.canRemember ? '처음 넣은 선반을 이 상품의 선반으로 기억해요' : '';
}

/** 선반에 안 넣은 물건을 골라 선반을 찍으면 남은 수량을 모두 넣는다. */
export function PutawayView({
  warehouseId,
  skuId,
  back,
  onHome,
  onReceipt,
}: {
  warehouseId: string | null;
  /** 처음에 고를 상품 */
  skuId?: string;
  /** 다른 창 위에 열렸을 때 돌아갈 곳 */
  back?: { label: string; run(): void };
  onHome?(): void;
  /** 선반이 새로 정해졌을 수 있어 아래 창이 그 상품을 다시 읽게 한다 */
  onReceipt?(receipt: QueueReceipt): void;
}) {
  const [done, setDone] = useState<ReadonlyMap<string, number>>(new Map());
  const list = usePutawayRows(warehouseId, done);
  const { rows } = list;
  const latestRows = useRef(rows);
  latestRows.current = rows;

  const { warehouseId: appWarehouseId } = useWarehouse();
  const [openedIn] = useState(appWarehouseId);
  const isMoved = useRef(false);
  isMoved.current = appWarehouseId !== openedIn;

  const api = useApiClient();
  const batch = usePutawayBatch();
  const undoing = useUndoPutaway();
  const runtime = useWorkRuntime();
  const runner = runtime?.runner;
  const canCreate = useWorkPermissions().data?.createShelf === true;
  const [chosen, setChosen] = useState<string | null>(skuId ?? null);
  const [placed, setPlaced] = useState(NOTHING_PLACED);
  const [isWrong, setIsWrong] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [unsettled, setUnsettled] = useState<Sent | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [before] = useState(() => document.activeElement);
  const running = useRef(false);
  const mine = useRef(new Set<string>());
  const justPut = useRef<JustPut | null>(null);
  const closed = useRef(false);
  const field = useRef<HTMLDivElement>(null);
  const { toast, show, hide } = useSaveToast();

  const subscribe = useCallback(
    (onChange: () => void) => runner?.subscribe(onChange) ?? (() => {}),
    [runner]
  );
  /** 앞서 열었던 화면이 남긴 것도 본다. 그것은 첫 시도에서 멈춰 있어도 이 화면이 풀어야 한다 */
  const waiting = useSyncExternalStore(subscribe, () =>
    runner
      ?.getSnapshot()
      .find(
        (op) =>
          (op.path === PUTAWAY_BATCH_PATH || op.path === PUTAWAY_UNDO_PATH) &&
          (op.status === 'uncertain' ||
            op.attempts > 1 ||
            !mine.current.has(op.id))
      )
  );
  const unknown = waiting
    ? (pendingWorkSummary(waiting) ?? '앞서 보낸 물건')
    : unsettled && !sending
      ? summaryOf(unsettled)
      : null;
  const locked = sending || unknown !== null || asking !== null;

  useEffect(() => {
    closed.current = false;

    return () => {
      closed.current = true;
      if (before instanceof HTMLElement) before.focus();
    };
  }, [before]);

  // 목록이 다시 읽혀 순서가 바뀌어도 찍으려던 상품이 바뀌지 않게 고른 상품을 붙잡아 둔다.
  const first = rows?.find(isOpen)?.skuId;

  useEffect(() => {
    if (chosen === null && first) setChosen(first);
  }, [chosen, first]);

  const current = rows?.find((r) => r.skuId === chosen && isOpen(r));
  const usualStock = useSkuWarehouseStock(
    current?.skuId ?? '',
    current ? warehouseId : null
  );

  const choose = (next: string | null) => {
    setChosen(next);
    setPlaced(NOTHING_PLACED);
    setIsWrong(false);
  };

  const pickRow = (row: PutawayRow) => {
    if (running.current || locked) return;

    justPut.current = null;
    setError('');

    if (row.skuId !== chosen) choose(row.skuId);
    else field.current?.querySelector('input')?.focus();
  };

  const sendPart = async (sent: Sent) => {
    const { key, lines } = sent.parts[sent.at];
    const tell = (state: QueueReceipt['state']) =>
      warehouseId &&
      onReceipt?.({
        key,
        state,
        warehouseId,
        skuIds: [sent.row.skuId, ...sent.displaced.map((d) => d.item.skuId)],
        isPutaway: true,
      });

    mine.current.add(key);
    setUnsettled(sent);
    tell('sent');

    try {
      const res = await batch.mutateAsync({
        lines,
        toLocationId: sent.shelf.id,
        ...(sent.row.canRemember && { rememberAsUsual: true }),
        ...(sent.at === 0 &&
          sent.displaced.length > 0 && {
            displaced: sent.displaced.map(({ item, to }) => ({
              skuId: item.skuId,
              toLocationId: to.id,
              quantity: item.quantity,
            })),
          }),
        idempotencyKey: key,
        summary: summaryOf(sent),
      });
      tell('received');

      return res;
    } catch (err) {
      // 작업을 기록하는 앱은 결과를 모르면 끝내지 않고 기다린다. 실패로 끝났으면 보내지 못했거나 거절된 것이다.
      if (runner || (err instanceof ApiError && err.outcome === 'rejected')) {
        setUnsettled(null);
        tell('rejected');
      }

      throw err;
    }
  };

  const undo = async (sent: Sent) => {
    if (running.current) return;

    if (isMoved.current)
      return setError(
        '창고가 바뀌어서 되돌리지 않았어요. 넣은 창고에서 확인해 주세요'
      );

    const key = crypto.randomUUID();
    const tell = (state: QueueReceipt['state']) =>
      warehouseId &&
      onReceipt?.({
        key,
        state,
        warehouseId,
        skuIds: [sent.row.skuId, ...sent.displaced.map((d) => d.item.skuId)],
        isPutaway: true,
      });

    running.current = true;
    mine.current.add(key);
    setSending(true);
    setAsking(null);
    setError('');
    hide();
    tell('sent');

    try {
      await undoing.mutateAsync({
        putawayKeys: sent.parts.map((p) => p.key),
        idempotencyKey: key,
        summary: workSummary([
          { name: sent.row.name, quantity: totalOf(sent.parts) },
        ]),
      });
      tell('received');

      if (closed.current) return;

      setDone((now) => {
        const next = new Map(now);

        for (const { lineId } of sent.parts.flatMap((p) => p.lines))
          next.delete(lineId);

        return next;
      });
      justPut.current = null;
      choose(sent.row.skuId);
      show({ kind: 'ok', detail: '되돌렸어요' });
    } catch (err) {
      if (runner || (err instanceof ApiError && err.outcome === 'rejected'))
        tell('rejected');

      setError(
        err instanceof WorkBlockedError
          ? err.message
          : refusalText(err, [400, 404, 409])
      );
    } finally {
      running.current = false;
      setSending(false);
    }
  };

  const goNext = (sent: Sent) => {
    const all = latestRows.current ?? [];
    const at = all.findIndex((r) => r.skuId === sent.row.skuId);
    const others = [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))];

    justPut.current = { shelfId: sent.shelf.id, at: Date.now() };
    choose(others.find(isOpen)?.skuId ?? null);
    show({
      kind: 'ok',
      detail: `${sent.row.name} ${count(sent.row.quantity)}개를 ${sent.shelf.code}에 넣었어요`,
      lines: sent.displaced.map(asideText),
      action: { label: '되돌리기', quiet: true, run: () => void undo(sent) },
    });
  };

  /** 나눠 보내다 멈췄을 때, 이미 넣은 묶음과 옮긴 상품을 알리고 되돌릴 수 있게 한다 */
  const tellPart = (sent: Sent, at: number) => {
    if (at === 0) return;

    const placed = { ...sent, parts: sent.parts.slice(0, at) };
    show({
      kind: 'warn',
      detail: `${sent.row.name} ${count(totalOf(placed.parts))}개까지만 ${sent.shelf.code}에 들어갔어요`,
      lines: sent.displaced.map(asideText),
      action: {
        label: '되돌리기',
        quiet: true,
        run: () => void undo(placed),
      },
    });
  };

  /** 넣지 못했으면 까닭을 돌려준다 */
  const send = async (first: Sent): Promise<string> => {
    if (running.current) return '';

    running.current = true;
    setSending(true);
    setError('');

    let at = first.at;

    try {
      for (; at < first.parts.length; at += 1) {
        if (at > first.at && isMoved.current) {
          setUnsettled(null);
          tellPart(first, at);

          return movedText(totalOf(first.parts.slice(at)));
        }

        const { lines } = first.parts[at];
        const res = await sendPart({ ...first, at });

        // 닫힌 화면은 나머지를 몰래 넣지 않는다. 다시 열면 남은 줄로 보인다.
        if (closed.current) return '';

        setDone((now) => {
          const next = new Map(now);

          for (const { lineId } of lines) next.set(lineId, res.receivedAt);

          return next;
        });
      }

      setUnsettled(null);
      setAsking(null);
      goNext(first);

      return '';
    } catch (err) {
      if (runner || (err instanceof ApiError && err.outcome === 'rejected'))
        tellPart(first, at);

      return err instanceof WorkBlockedError
        ? err.message
        : refusalText(err, [400, 404, 409]);
    } finally {
      running.current = false;
      setSending(false);
    }
  };

  const sendOrTell = async (sent: Sent) => {
    const failed = await send(sent);

    if (failed) {
      setAsking(null);
      setError(failed);
    }
  };

  const sentOf = (
    row: PutawayRow,
    shelf: Shelf,
    displaced: Displaced[] = []
  ): Sent => ({ row, shelf, parts: partsOf(row.lines), at: 0, displaced });

  const readOthers = async (row: PutawayRow, shelf: Shelf) => {
    const at =
      warehouseId && (await readOccupiedShelf(api, warehouseId, shelf.id));

    if (!at || at.products.some((p) => p.skuId === row.skuId && p.isUsual))
      return [];

    return at.products.filter((p) => p.skuId !== row.skuId);
  };

  /** 다른 상품이 있는 선반이면 넣기 전에 묻는다. 이 상품의 정해진 선반이면 묻지 않는다 */
  const putOrAsk = async (row: PutawayRow, shelf: Shelf) => {
    running.current = true;
    setSending(true);
    setError('');

    try {
      const others = await readOthers(row, shelf);

      if (closed.current) return;
      if (isMoved.current) return setError(movedText(row.quantity));

      if (others.length > 0) {
        hide();

        return setAsking({ row, shelf, others, error: '', turn: 0 });
      }
    } catch (err) {
      return setError(stockErrorText(err));
    } finally {
      running.current = false;
      setSending(false);
    }

    await sendOrTell(sentOf(row, shelf));
  };

  const answer = async (asked: Asking, displaced: Displaced[]) => {
    if (isMoved.current) {
      setAsking(null);

      return setError(movedText(asked.row.quantity));
    }

    const sent = sentOf(asked.row, asked.shelf, displaced);

    if (!displaced.length) return sendOrTell(sent);

    const failed = await send(sent);

    if (!failed) return;

    running.current = true;
    setSending(true);
    const row =
      latestRows.current?.find((r) => r.skuId === asked.row.skuId) ?? asked.row;
    const others = await readOthers(row, asked.shelf).catch(() => []);
    running.current = false;
    setSending(false);

    if (closed.current) return;

    if (others.length && !isMoved.current)
      return setAsking({
        ...asked,
        row,
        others,
        error: failed,
        turn: asked.turn + 1,
      });

    setAsking(null);
    setError(failed);
  };

  /** 다음 상품으로 넘어온 줄 모르고 스캐너가 같은 선반을 또 읽었을 수 있는지 */
  const isRepeated = (shelf: Shelf, enteredAt: number) => {
    const last = justPut.current;

    if (!last) return false;

    if (last.shelfId !== shelf.id) {
      last.askedAt = undefined;

      return false;
    }

    if (last.askedAt !== undefined)
      return enteredAt - last.askedAt < CONFIRM_MS;

    if (enteredAt - last.at >= REPEAT_MS) return false;

    last.askedAt = Date.now();
    show({
      kind: 'warn',
      detail: `방금 넣은 선반이에요. 이 상품도 ${shelf.code}에 넣으려면 한 번 더 찍어 주세요`,
    });

    return true;
  };

  /** `enteredAt` 은 선반을 찍거나 누른 때다. 선반을 찾는 데 걸린 시간은 세지 않는다 */
  const put = (shelf: Shelf, enteredAt: number) => {
    if (!current || locked || running.current) return;

    if (isMoved.current) return setError(movedText(current.quantity));

    if (isRepeated(shelf, enteredAt)) return setPlaced(NOTHING_PLACED);

    void putOrAsk(current, shelf);
  };

  const recheckStored = async (id: string) => {
    try {
      const [op] = (await runner?.recheck([id])) ?? [];

      if (op?.status === 'rejected' && !mine.current.has(id))
        setError(
          op.path === PUTAWAY_UNDO_PATH
            ? '되돌리지 못했어요. 넣은 물건은 선반에 그대로 있어요'
            : '앞서 보낸 적치는 반영되지 않았어요. 다시 넣어 주세요'
        );
      else if (op && op.status !== 'confirmed' && op.status !== 'rejected')
        show({
          kind: 'warn',
          detail: '아직 확인하지 못했어요. 잠시 뒤 다시 눌러 주세요',
        });

      await list.refetch();
    } catch (err) {
      setError(stockErrorText(err));
    }
  };

  const recheck = () => {
    if (waiting) return void recheckStored(waiting.id);

    if (unsettled) void sendOrTell(unsettled);
  };

  // 칸을 벗어난 채 찍은 선반은 어느 상품에 넣을지 화면과 어긋날 수 있어 넣지 않고 다시 찍게 한다.
  const isAsking = useRef(false);
  isAsking.current = asking !== null;
  useScanner(
    useCallback(() => {
      if (isAsking.current) return;

      show({
        kind: 'warn',
        detail: running.current
          ? '앞 상품을 선반에 넣는 중이에요. 끝나면 다시 찍어 주세요'
          : '선반을 다시 찍어 주세요',
      });
      field.current?.querySelector('input')?.focus();
    }, [show])
  );

  const exit = back ?? { label: '처음 화면', run: onHome };

  const leave = () => {
    if (sending && unknown === null)
      return show({ kind: 'warn', detail: STILL_SENDING });

    exit.run?.();
  };

  useEscape(leave);

  const content = (
    <>
      <SaveToast toast={toast} />
      <div className="pophead puthead">
        <div>
          <h2>적치</h2>
          {rows && <span>선반에 안 넣은 물건 {count(rows.length)}건</span>}
        </div>
        <button type="button" className="btn lg" onClick={leave}>
          {exit.label} <span className="kbd">Esc</span>
        </button>
      </div>
      {unknown && (
        <div className="putnote" role="status">
          {`${unknown} ${waiting?.path === PUTAWAY_UNDO_PATH ? '되돌리기' : '적치'} 결과를 아직 확인하지 못했어요`}
          <button type="button" className="btn sm" onClick={recheck}>
            다시 확인
          </button>
        </div>
      )}
      {error && (
        <div className="errline" role="alert">
          {error}
        </div>
      )}
      {list.error && !list.isFetching && (
        <div className="errline putnote" role="alert">
          적치 목록을 불러오지 못했어요
          <button
            type="button"
            className="btn sm"
            onClick={() => void list.refetch()}
          >
            다시 불러오기
          </button>
        </div>
      )}
      <div className="putbody">
        <section
          className="card putlist"
          aria-label="적치할 물건"
          aria-busy={rows === null}
        >
          <div className="puthd">
            <span className="pname1">상품</span>
            <span className="psrc">들어온 곳</span>
            <span className="pqty">남은 수량</span>
            <span className="pusual">정해진 선반</span>
          </div>
          <div className="scroll">
            {rows?.map((row) => {
              const cells = (
                <>
                  <span className="pname1">
                    {row.name}
                    {row.blocked.map((b) => (
                      <small key={b.reason}>
                        {isOpen(row) ? blockedNote(b) : b.reason}
                      </small>
                    ))}
                  </span>
                  <span className="psrc">{row.source}</span>
                  <span className="pqty">{count(row.quantity)}개</span>
                  <span className={row.usualCode ? 'pusual' : 'pusual none'}>
                    {row.usualCode ?? '없음'}
                  </span>
                </>
              );

              return !isOpen(row) ? (
                <div key={row.skuId} className="putrow off">
                  {cells}
                </div>
              ) : (
                <button
                  key={row.skuId}
                  type="button"
                  className="putrow"
                  aria-pressed={row.skuId === current?.skuId}
                  disabled={locked}
                  onClick={() => pickRow(row)}
                >
                  {cells}
                </button>
              );
            })}
            {rows?.length === 0 && (
              <div className="putempty">선반에 넣을 물건이 없어요</div>
            )}
          </div>
        </section>
        <section className="card putside" aria-label="고른 물건">
          {current ? (
            <>
              <div>
                <h3>{current.name}</h3>
                <div className="putsub">{current.source}</div>
              </div>
              <div className="puttiles">
                <div>
                  <span>넣을 수량</span>
                  <b>
                    {count(current.quantity)}
                    <small> 개</small>
                  </b>
                </div>
                <div>
                  <span>정해진 선반</span>
                  <b className={current.usualCode ? undefined : 'none'}>
                    {current.usualCode ?? '없음'}
                  </b>
                </div>
              </div>
              <div ref={field}>
                <ShelfField
                  key={current.skuId}
                  sku={{
                    skuId: current.skuId,
                    usualShelfId: usualStock.data?.usualShelfId ?? null,
                    usualShelfCode: usualStock.data?.usualShelfCode ?? null,
                    canRememberUsual: current.canRemember,
                  }}
                  warehouseId={warehouseId}
                  label="넣을 선반"
                  placeholder="선반 바코드를 찍어 주세요"
                  hint={hintOf(current, sending ? null : placed.shelf)}
                  value={placed.shelf}
                  text={placed.text}
                  invalid={isWrong}
                  disabled={locked}
                  autoFocus={!locked}
                  canCreate={canCreate}
                  onText={(text) => {
                    setPlaced({ text, shelf: null });
                    setIsWrong(false);
                  }}
                  onPick={(shelf, _created, enteredAt) => {
                    setPlaced({ text: shelf.code, shelf });
                    setIsWrong(false);

                    if (enteredAt !== null) put(shelf, enteredAt);
                  }}
                  onMissing={(text) => {
                    setIsWrong(true);
                    show({
                      kind: 'warn',
                      detail: unknownShelfText(text, canCreate),
                    });
                  }}
                  onDone={(picked, enteredAt) => {
                    if (!picked && placed.shelf) put(placed.shelf, enteredAt);
                  }}
                />
              </div>
            </>
          ) : (
            <div className="putsub">
              {rows?.some(isOpen)
                ? '넣을 상품을 왼쪽에서 골라 주세요'
                : rows
                  ? '입고존에 남은 물건이 생기면 여기에 나와요'
                  : warehouseId
                    ? '적치 목록을 불러오고 있어요'
                    : '창고를 먼저 골라 주세요'}
            </div>
          )}
        </section>
      </div>
      {asking && warehouseId && unknown === null && (
        <OccupiedShelfDialog
          key={asking.turn}
          warehouseId={warehouseId}
          shelf={asking.shelf}
          others={asking.others}
          error={asking.error}
          busy={sending}
          onClose={() => {
            setAsking(null);
            setPlaced(NOTHING_PLACED);
          }}
          onTogether={() => void answer(asking, [])}
          onMove={(moves) => void answer(asking, moves)}
        />
      )}
    </>
  );

  if (!back)
    return (
      <div className="stock-app">
        <main className="main">{content}</main>
      </div>
    );

  return (
    <div className="dim">
      <section
        className="popbox"
        role="dialog"
        aria-modal="true"
        aria-label="적치"
      >
        {content}
      </section>
    </div>
  );
}

/** 첫 화면에서 여는 적치 화면 */
export function PutawayPage() {
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();

  return (
    <PutawayView
      key={warehouseId}
      warehouseId={warehouseId}
      onHome={() => void navigate({ to: '/' })}
    />
  );
}

/** 상품 입고 창과 인쇄대기 창 오른쪽 위의 단추 */
export function PutawayButton({
  warehouseId,
  onOpen,
}: {
  warehouseId: string | null;
  onOpen(): void;
}) {
  const { rows } = usePutawayRows(warehouseId);

  return (
    <button
      type="button"
      className="btn"
      disabled={!warehouseId}
      onClick={onOpen}
    >
      {rows ? `적치 ${count(rows.length)}건` : '적치'}
    </button>
  );
}
