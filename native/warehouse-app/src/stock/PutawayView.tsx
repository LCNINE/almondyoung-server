import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { ApiError } from '../core/data/httpClient';
import { useScanner } from '../core/hardware/scan/useScanner';
import { useWorkRuntime } from '../core/operations/OperationContext';
import { WorkBlockedError } from '../core/operations/operationStore';
import {
  pendingWorkSummary,
  workSummary,
} from '../core/operations/pendingWork';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { usePutawayBatch } from '../domains/inbound/mutations';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import { useSkuWarehouseStock } from '../domains/inventory/useSkuDetail';
import { refusalText, stockErrorText } from './api';
import type { QueueReceipt } from './labelQueue';
import {
  PUTAWAY_BATCH_PATH,
  PUTAWAY_MAX_LINES,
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

/** 보낸 적치 한 번. 결과를 모르면 이 본문과 키 그대로 다시 보낸다 */
interface Sent {
  key: string;
  row: PutawayRow;
  shelf: Shelf;
  quantity: number;
  body: {
    lines: PutawayRow['lines'];
    toLocationId: string;
    rememberAsUsual?: true;
  };
}

const summaryOf = ({ row, quantity }: Sent) =>
  workSummary([{ name: row.name, quantity }]);

const isOpen = (row: PutawayRow) => row.blocked === null;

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
  const batch = usePutawayBatch();
  const runtime = useWorkRuntime();
  const runner = runtime?.runner;
  const canCreate = useWorkPermissions().data?.createShelf === true;
  const [chosen, setChosen] = useState<string | null>(skuId ?? null);
  const [placed, setPlaced] = useState(NOTHING_PLACED);
  const [isWrong, setIsWrong] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [unsettled, setUnsettled] = useState<Sent | null>(null);
  const [before] = useState(() => document.activeElement);
  const running = useRef(false);
  const closed = useRef(false);
  const field = useRef<HTMLDivElement>(null);
  const { toast, show } = useSaveToast();

  const subscribe = useCallback(
    (onChange: () => void) => runner?.subscribe(onChange) ?? (() => {}),
    [runner]
  );
  /** 앞서 열었던 화면이 남긴 것도 본다 */
  const waiting = useSyncExternalStore(subscribe, () =>
    runner
      ?.getSnapshot()
      .find(
        (op) =>
          op.path === PUTAWAY_BATCH_PATH &&
          (op.status === 'uncertain' || op.attempts > 1)
      )
  );
  const unknown = waiting
    ? (pendingWorkSummary(waiting) ?? '앞서 보낸 물건')
    : unsettled && !sending
      ? summaryOf(unsettled)
      : null;
  const locked = sending || unknown !== null;

  useEffect(() => {
    closed.current = false;

    return () => {
      closed.current = true;
      if (before instanceof HTMLElement) before.focus();
    };
  }, [before]);

  // 목록이 다시 읽혀 순서가 바뀌어도 찍으려던 상품이 바뀌지 않게 고른 상품을 붙잡아 둔다.
  const first = rows?.find(isOpen)?.key;

  useEffect(() => {
    if (chosen === null && first) setChosen(first);
  }, [chosen, first]);

  const current = rows?.find((r) => r.key === chosen && isOpen(r));
  const usualStock = useSkuWarehouseStock(
    current?.skuId ?? '',
    current ? warehouseId : null
  );
  const lines = current?.lines.slice(0, PUTAWAY_MAX_LINES) ?? [];
  const quantity = lines.reduce((t, l) => t + l.quantity, 0);

  const choose = (key: string | null) => {
    setChosen(key);
    setPlaced(NOTHING_PLACED);
    setIsWrong(false);
  };

  const pickRow = (row: PutawayRow) => {
    if (running.current || locked) return;

    setError('');
    if (row.key !== chosen) choose(row.key);
    else field.current?.querySelector('input')?.focus();
  };

  const send = async (sent: Sent) => {
    if (running.current) return;

    running.current = true;
    setSending(true);
    setUnsettled(sent);
    setError('');

    try {
      const res = await batch.mutateAsync({
        ...sent.body,
        idempotencyKey: sent.key,
        summary: summaryOf(sent),
      });
      setUnsettled(null);
      if (warehouseId)
        onReceipt?.({
          key: sent.key,
          state: 'received',
          warehouseId,
          skuIds: [sent.row.skuId],
        });

      if (closed.current) return;

      setDone((now) => {
        const next = new Map(now);
        for (const { lineId } of sent.body.lines)
          next.set(lineId, res.receivedAt);

        return next;
      });

      const at = rows?.findIndex((r) => r.key === sent.row.key) ?? -1;
      const others = [
        ...(rows?.slice(at + 1) ?? []),
        ...(rows?.slice(0, Math.max(at, 0)) ?? []),
      ];
      const hasRest = sent.row.lines.length > sent.body.lines.length;
      choose(hasRest ? sent.row.key : (others.find(isOpen)?.key ?? null));
      show({
        kind: 'ok',
        detail: `${sent.row.name} ${count(sent.quantity)}개 → ${sent.shelf.code}${res.usualShelfSet ? ' · 이 상품의 선반으로 기억해요' : ''}`,
      });
    } catch (err) {
      // 작업을 기록하는 앱은 결과를 모르면 끝내지 않고 기다린다. 실패로 끝났으면 보내지 못했거나 거절된 것이다.
      if (runner || (err instanceof ApiError && err.outcome === 'rejected'))
        setUnsettled(null);

      setError(
        err instanceof WorkBlockedError
          ? err.message
          : refusalText(err, [400, 404])
      );
    } finally {
      running.current = false;
      setSending(false);
    }
  };

  const put = (shelf: Shelf) => {
    if (!current || locked) return;

    void send({
      key: crypto.randomUUID(),
      row: current,
      shelf,
      quantity,
      body: {
        lines,
        toLocationId: shelf.id,
        ...(current.canRemember && { rememberAsUsual: true }),
      },
    });
  };

  const recheck = () => {
    if (waiting)
      return void runner
        ?.recheck([waiting.id])
        .then(() => list.refetch())
        .catch((err: unknown) => setError(stockErrorText(err)));

    if (unsettled) void send(unsettled);
  };

  // 칸을 벗어난 채 찍은 선반은 어느 상품에 넣을지 화면과 어긋날 수 있어 넣지 않고 다시 찍게 한다.
  useScanner(
    useCallback(() => {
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
          {`${unknown} 적치 결과를 아직 확인하지 못했어요`}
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
                    {row.blocked && <small>{row.blocked}</small>}
                  </span>
                  <span className="psrc">{row.source}</span>
                  <span className="pqty">{count(row.quantity)}개</span>
                  <span className={row.usualCode ? 'pusual' : 'pusual none'}>
                    {row.usualCode ?? '없음'}
                  </span>
                </>
              );

              return row.blocked ? (
                <div key={row.key} className="putrow off">
                  {cells}
                </div>
              ) : (
                <button
                  key={row.key}
                  type="button"
                  className="putrow"
                  aria-pressed={row.key === current?.key}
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
                    {count(quantity)}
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
              {current.lines.length > lines.length && (
                <div className="putsub">
                  {`입고 ${count(PUTAWAY_MAX_LINES)}건씩 나눠 넣어요. 나머지는 이어서 넣어 주세요`}
                </div>
              )}
              <div ref={field}>
                <ShelfField
                  key={current.key}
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
                  onPick={(shelf, _created, entered) => {
                    setPlaced({ text: shelf.code, shelf });
                    setIsWrong(false);
                    if (entered) put(shelf);
                  }}
                  onMissing={(text) => {
                    setIsWrong(true);
                    show({
                      kind: 'warn',
                      detail: unknownShelfText(text, canCreate),
                    });
                  }}
                  onDone={() => {
                    if (placed.shelf) put(placed.shelf);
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
