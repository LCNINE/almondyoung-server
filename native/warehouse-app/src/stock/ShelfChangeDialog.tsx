import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { ApiError } from '../core/data/httpClient';
import { preventScanEnterActivation } from '../core/hardware/scan/hidScanBoundary';
import { useScanner } from '../core/hardware/scan/useScanner';
import { useWorkRuntime } from '../core/operations/OperationContext';
import { validateOperationResult } from '../core/operations/operationResult';
import { storedRejection } from '../core/operations/operationRunner';
import { isTooOldToResend } from '../core/operations/operationStore';
import { pendingWorkSummary } from '../core/operations/pendingWork';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { workStatus } from '../core/operations/workStatus';
import { stockErrorText } from './api';
import type { QueueReceipt } from './labelQueue';
import { shelfText } from './shelfCode';
import { ShelfField } from './ShelfField';
import { useFindShelf, type Placed } from './shelves';
import { SkeletonTableRows } from './Skeleton';
import { FormRow, StockWindow, useFocusBack } from './StockWindow';
import {
  changedText,
  movableTo,
  readShelfState,
  shelfChangeError,
  shelfChangeOf,
  useChangeUsualShelf,
  USUAL_SHELF_PATH,
  type ShelfChangeBody,
  type ShelfChanged,
  type ShelfPlace,
  type ShelfState,
} from './usualShelf';

const NOTHING_PLACED: Placed = { text: '', shelf: null };
/** 고른 Enter 를 스캐너가 한 번 더 보낸 것으로 보는 시간 */
const SAME_ENTER_MS = 300;
/** 서버가 한 번에 받는 옮길 자리 수 */
const MAX_MOVES = 200;

const count = (n: number) => n.toLocaleString('ko-KR');

interface Sent {
  key: string;
  body: ShelfChangeBody;
  summary: string;
}

function isShelfChanged(value: unknown): value is ShelfChanged {
  try {
    validateOperationResult(USUAL_SHELF_PATH, value);

    return true;
  } catch {
    return false;
  }
}

export function ShelfChangeDialog({
  skuId,
  skuName,
  warehouseId,
  onReceipt,
  onClose,
  onDone,
}: {
  skuId: string;
  skuName: string;
  warehouseId: string;
  onReceipt?(receipt: QueueReceipt): void;
  onClose(): void;
  onDone(text: string): void;
}) {
  const api = useApiClient();
  const findShelf = useFindShelf();
  const change = useChangeUsualShelf();
  const runner = useWorkRuntime()?.runner;
  const canCreate = useWorkPermissions().data?.createShelf === true;
  const [seen, setSeen] = useState<ShelfState | null>(null);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState('');
  const [placed, setPlaced] = useState(NOTHING_PLACED);
  const [carry, setCarry] = useState(true);
  const [error, setError] = useState('');
  const [isWrong, setIsWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [unsettled, setUnsettled] = useState<Sent | null>(null);
  const running = useRef(false);
  const closed = useRef(false);
  const readTurn = useRef(0);
  const pickedAt = useRef(0);
  const mine = useRef(new Set<string>());
  const field = useRef<HTMLDivElement>(null);
  useFocusBack();

  const subscribe = useCallback(
    (onChange: () => void) => runner?.subscribe(onChange) ?? (() => {}),
    [runner]
  );
  /** 앞서 열었던 창이나 앱을 다시 켜기 전에 보낸 것도 본다 */
  const waiting = useSyncExternalStore(subscribe, () =>
    runner?.getSnapshot().find((op) => {
      if (op.path !== USUAL_SHELF_PATH) return false;

      const of = shelfChangeOf(op);

      return (
        of?.skuId === skuId &&
        of.warehouseId === warehouseId &&
        (op.status === 'uncertain' ||
          op.attempts > 1 ||
          !mine.current.has(op.id))
      );
    })
  );
  const unknown = waiting
    ? (pendingWorkSummary(waiting) ?? skuName)
    : unsettled && !busy
      ? unsettled.summary
      : null;
  const locked = busy || unknown !== null;
  const tooOld = waiting !== undefined && isTooOldToResend(waiting, Date.now());
  const { warehouseId: appWarehouseId } = useWarehouse();
  const [openedFor] = useState({ skuId, appWarehouseId });
  const isMoved = useRef(false);
  isMoved.current =
    openedFor.skuId !== skuId || openedFor.appWarehouseId !== appWarehouseId;

  useEffect(() => {
    closed.current = false;

    return () => {
      closed.current = true;
    };
  }, []);

  const reread = useCallback(async () => {
    readTurn.current += 1;
    const turn = readTurn.current;
    setReading(true);
    setReadError('');

    try {
      const now = await readShelfState(api, skuId, warehouseId);

      if (turn === readTurn.current) setSeen(now);
    } catch (err) {
      if (turn !== readTurn.current) return;

      setSeen(null);
      setReadError(stockErrorText(err));
    } finally {
      if (turn === readTurn.current) setReading(false);
    }
  }, [api, skuId, warehouseId]);

  const waitingId = waiting?.id;

  // 앞서 보낸 변경이 풀리면 선반과 수량이 바뀌었을 수 있다.
  useEffect(() => {
    void reread();
  }, [reread, waitingId]);

  const usual = seen?.usual ?? null;
  const to = placed.shelf;
  const movable = seen ? movableTo(seen, to) : [];
  const willMove = ({ isSystem, locationId }: ShelfPlace) =>
    carry && !isSystem && locationId !== to?.id;

  const focusField = () => field.current?.querySelector('input')?.focus();

  const refuse = (text: string) => {
    setError(text);
    setIsWrong(true);
    focusField();
  };

  const finish = (result: unknown) => {
    if (!isShelfChanged(result)) return onDone(`${skuName} 정해진 선반 변경`);

    const { changed, movedQuantity, toCode } = result;
    const moved = `${count(movedQuantity)}개`;

    if (!changed && movedQuantity > 0)
      return onDone(`${skuName} ${moved} → ${toCode}`);

    onDone(
      `${skuName} 정해진 선반 변경 → ${toCode}${movedQuantity > 0 ? ` · ${moved} 옮김` : ''}`
    );
  };

  /** 결과를 모르면 같은 것을 다시 보낸다 */
  const send = async (sent: Sent) => {
    const tell = (state: QueueReceipt['state']) =>
      onReceipt?.({
        key: sent.key,
        state,
        warehouseId,
        skuIds: [skuId],
        isShelfChange: true,
      });

    mine.current.add(sent.key);
    setUnsettled(sent);
    tell('sent');

    try {
      const result = await change.mutateAsync({
        ...sent.body,
        idempotencyKey: sent.key,
        summary: sent.summary,
      });
      setUnsettled(null);
      tell('received');

      if (!closed.current) finish(result);
    } catch (err) {
      // 작업을 기록하는 앱은 결과를 모르면 끝내지 않고 기다린다. 실패로 끝났으면 보내지 못했거나 거절된 것이다.
      if (runner || (err instanceof ApiError && err.outcome === 'rejected')) {
        setUnsettled(null);
        tell('rejected');
        void reread();
      }

      throw err;
    }
  };

  const run = async (work: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setBusy(true);
    setError('');
    setIsWrong(false);

    try {
      await work();
    } catch (err) {
      setError(shelfChangeError(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const submit = () => {
    if (!seen || reading || locked) return;
    if (!placed.text.trim()) return refuse('새 선반을 넣어 주세요');

    void run(async () => {
      const target =
        placed.shelf ?? (await findShelf(warehouseId, placed.text));

      if (!target) return refuse(`없는 선반이에요 ${shelfText(placed.text)}`);

      setPlaced({ text: target.code, shelf: target });
      readTurn.current += 1;
      const now = await readShelfState(api, skuId, warehouseId);
      const changed = changedText(seen, now);
      setSeen(now);

      if (changed) return setError(changed);

      const moves = carry
        ? movableTo(now, target).map((p) => ({
            fromLocationId: p.locationId,
            quantity: p.quantity,
          }))
        : [];

      if (target.id === now.usual?.id && !moves.length)
        return refuse('이미 정해진 선반이에요');

      if (moves.length > MAX_MOVES)
        return setError(
          `한 번에 ${MAX_MOVES}곳까지 옮길 수 있어요. 지금은 ${moves.length}곳이라 보내지 않았어요`
        );

      if (closed.current) return;

      if (isMoved.current)
        return setError(
          '작업 창고나 상품이 바뀌어 보내지 않았어요. 창을 닫고 다시 열어 주세요'
        );

      await send({
        key: crypto.randomUUID(),
        body: { skuId, warehouseId, toLocationId: target.id, moves },
        summary: `${skuName} → ${target.code}`,
      });
    });
  };

  const recheckStored = async (id: string) => {
    setChecking(true);
    setError('');

    try {
      const [op] = (await runner?.recheck([id])) ?? [];

      if (closed.current || mine.current.has(id)) return;

      if (op?.status === 'confirmed') finish(op.result);
      else if (op?.status === 'rejected')
        setError(shelfChangeError(storedRejection(op)));
      else setError('아직 확인하지 못했어요. 잠시 뒤 다시 눌러 주세요');
    } catch (err) {
      setError(stockErrorText(err));
    } finally {
      setChecking(false);
    }
  };

  const recheck = () => {
    if (waiting) return void recheckStored(waiting.id);

    if (unsettled) void run(() => send(unsettled));
  };

  // 칸 밖에서 찍은 선반을 쓰면 화면에 보인 선반과 어긋날 수 있어 다시 찍게 한다.
  useScanner(
    useCallback(() => {
      if (running.current) return;

      setError('선반을 다시 찍어 주세요');
      field.current?.querySelector('input')?.focus();
    }, [])
  );

  const cannotClose = busy && unknown === null;

  const close = () => {
    if (!cannotClose) onClose();
  };

  const hint = !to
    ? ''
    : to.id === usual?.id
      ? '지금 정해진 선반이에요'
      : '새로 정할 선반이에요';

  return (
    <StockWindow
      title="선반 변경"
      size="w2"
      notes={[
        '정해진 선반을 새 선반으로 바꿔요',
        '다음부터 입고할 때 새 선반이 미리 채워져요',
      ]}
      error={error}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            className="btn dark"
            disabled={!seen || reading || locked}
            onKeyDown={(e) => preventScanEnterActivation(e.nativeEvent)}
            onClick={submit}
          >
            변경하기
          </button>
          <button
            type="button"
            className="btn"
            disabled={cannotClose}
            onClick={close}
          >
            닫기
          </button>
        </>
      }
    >
      {unknown && (
        <div className="putnote" role="status">
          {tooOld
            ? workStatus([waiting], Date.now()).message
            : `${unknown} 선반 변경 결과를 아직 확인하지 못했어요`}
          {!tooOld && (
            <button
              type="button"
              className="btn sm"
              disabled={checking}
              onClick={recheck}
            >
              다시 확인
            </button>
          )}
        </div>
      )}
      {readError && (
        <div className="errline putnote" role="alert">
          {readError}
          <button
            type="button"
            className="btn sm"
            onClick={() => void reread()}
          >
            다시 읽기
          </button>
        </div>
      )}
      <div>
        <FormRow label="옵션명">
          <span className="wval">{skuName}</span>
        </FormRow>
        <FormRow label="정해진 선반">
          <span className="wval">
            {seen
              ? (usual?.code ?? '없음')
              : reading
                ? '읽는 중'
                : '읽지 못했어요'}
          </span>
        </FormRow>
        <FormRow label="새 선반">
          <div
            ref={field}
            className="shelfnew"
            onKeyDownCapture={(e) => {
              // 누르고 있는 Enter 가 고른 뒤 바꾸기까지 이어지지 않게 한다.
              if (e.key !== 'Enter' || !e.repeat) return;

              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <ShelfField
              sku={{
                skuId,
                usualShelfId: usual?.id ?? null,
                usualShelfCode: usual?.code ?? null,
              }}
              warehouseId={warehouseId}
              label="새 선반"
              placeholder="예: A-01-02"
              hint={hint}
              places={
                seen
                  ? movableTo(seen, null).map((p) => ({
                      id: p.locationId,
                      code: p.name,
                      quantity: p.quantity,
                    }))
                  : []
              }
              emptyGuide="선반 바코드를 찍거나 번호를 적어 주세요"
              value={to}
              text={placed.text}
              invalid={isWrong}
              disabled={!seen || locked}
              autoFocus={seen !== null && !locked}
              canCreate={canCreate}
              onText={(text) => {
                setPlaced({ text, shelf: null });
                setError('');
                setIsWrong(false);
              }}
              onPick={(shelf) => {
                pickedAt.current = Date.now();
                setPlaced({ text: shelf.code, shelf });
                setError('');
                setIsWrong(false);
              }}
              onMissing={(text) => refuse(`없는 선반이에요 ${shelfText(text)}`)}
              onDone={(picked, enteredAt, wasOpen) => {
                if (picked || wasOpen) return;
                if (enteredAt - pickedAt.current < SAME_ENTER_MS) return;

                submit();
              }}
            />
          </div>
        </FormRow>
      </div>
      {movable.length > 0 && (
        <label className="rad">
          <input
            type="checkbox"
            checked={carry}
            disabled={locked}
            onChange={(e) => {
              setCarry(e.target.checked);
              setError('');
            }}
          />
          지금 있는 물건도 새 선반으로 옮기기
        </label>
      )}
      <div className="wbox">
        <table aria-label="지금 있는 물건" aria-busy={reading}>
          <thead>
            <tr>
              <th scope="col">현재 위치</th>
              <th scope="col" className="n">
                현재 수량
              </th>
              <th scope="col" className="n">
                옮길 수량
              </th>
            </tr>
          </thead>
          <tbody>
            {!seen && reading && <SkeletonTableRows cols={3} rows={2} />}
            {seen?.places.map((p) => (
              <tr key={p.locationId}>
                <td>{p.name}</td>
                <td className="n">{`${count(p.quantity)} 개`}</td>
                <td className="n">
                  {p.isSystem
                    ? '적치에서 넣어요'
                    : willMove(p)
                      ? `${count(p.quantity)} 개`
                      : '-'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {seen?.places.length === 0 && (
          <div className="empty" style={{ padding: 22, color: '#6e6e73' }}>
            재고가 없어서 정해진 선반만 바꿔요
          </div>
        )}
      </div>
    </StockWindow>
  );
}
