import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { errorMessage } from '../../core/data/errorMessage';
import { ApiError } from '../../core/data/httpClient';
import { cn } from '../../core/design/cn';
import { NumberPad } from '../../core/design/NumberPad';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { workSummary } from '../../core/operations/pendingWork';
import { usePutaway } from '../../domains/inbound/mutations';
import { receiptFeedback } from '../../domains/inbound/receiptFeedback';
import {
  RememberUsualToggle,
  usualShelfNotice,
} from '../../domains/inbound/RememberUsualToggle';
import type { PutawayTarget, ShelfInput } from '../../domains/inbound/types';
import { useReceiptReconciliation } from '../../domains/inbound/useReceiptReconciliation';
import { StockHistoryPanel } from '../../domains/inventory/StockHistoryPanel';
import { useSkuWarehouseStock } from '../../domains/inventory/useSkuDetail';
import type { LocationSearchResult } from '../../domains/warehouse/useLocationSearch';
import { useLocationSearch } from '../../domains/warehouse/useLocationSearch';

interface Shelf {
  id: string;
  code: string;
}

type Step = 1 | 2 | 3;

const STEPS: [string, Step][] = [
  ['수량 정하기', 1],
  ['선반 찍기', 2],
  ['확인', 3],
];

function badgeOf(how: ShelfInput, usual: boolean) {
  if (how === 'picked') return '직접 고름';

  return `${usual ? '평소 선반' : '다른 선반'} · ${how === 'scan' ? '찍어서 확인됨' : '입력함'}`;
}

/** 스테이션 적치 — 수량 정하기 → 선반 찍기 → 확인. 남으면 1단계로 이어서 올린다. */
export function StationPutawayFlow({
  target,
  warehouseId,
  layout = 'station',
  onClose,
  onFinished,
}: {
  target: PutawayTarget;
  warehouseId: string;
  layout?: 'station' | 'handheld';
  onClose: () => void;
  onFinished: (message: string) => void;
}) {
  const handheld = layout === 'handheld';
  const api = useApiClient();
  const putaway = usePutaway();
  const receipt = useReceiptReconciliation({
    lineId: target.lineId,
    warehouseId,
    expectedSource: target.source,
  });
  const stock = useSkuWarehouseStock(target.skuId, warehouseId);
  const [pending, setPending] = useState(target.pendingQty);
  const [step, setStep] = useState<Step>(1);
  const [qty, setQty] = useState(target.pendingQty);
  const [pad, setPadState] = useState<number | null>(null);
  const padRef = useRef<number | null>(null);
  const [dest, setDest] = useState<{ shelf: Shelf; how: ShelfInput } | null>(
    null
  );
  const [ask, setAsk] = useState<{ shelf: Shelf; how: ShelfInput } | null>(
    null
  );
  const [manual, setManual] = useState(false);
  const [typed, setTyped] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idempotencyKey = useRef(crypto.randomUUID());
  const lookup = useRef(0);
  const [remember, setRemember] = useState(true);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  function setPad(value: number | null) {
    padRef.current = value;
    setPadState(value);
  }

  const usual: Shelf | null =
    receipt.state?.usualLocationId &&
    receipt.state.usualLocationCode &&
    receipt.state.usualLocationId !== target.originLocationId
      ? {
          id: receipt.state.usualLocationId,
          code: receipt.state.usualLocationCode,
        }
      : null;
  const canRemember = !usual && receipt.state?.canRememberUsual === true;
  const shelves = useLocationSearch(warehouseId, '', 'putaway-destination', {
    listWhenEmpty: manual,
  });
  const locationNames = new Map(
    (stock.data?.details ?? []).map((row) => [row.locationId, row.locationCode])
  );
  const here = (stock.data?.details ?? []).filter(
    (row) => row.quantity > 0 && row.stockState === 'ON_HAND'
  );

  function chooseShelf(shelf: Shelf, how: ShelfInput) {
    if (how === 'picked') lookup.current += 1;
    setNotice(null);
    setManual(false);
    if (how !== 'picked' && shelf.id !== usual?.id) {
      setAsk({ shelf, how });
      return;
    }

    toConfirm({ shelf, how });
  }

  function toConfirm(next: { shelf: Shelf; how: ShelfInput }) {
    idempotencyKey.current = crypto.randomUUID();
    setAsk(null);
    setDest(next);
    setStep(3);
  }

  async function findShelf(code: string, how: ShelfInput) {
    const trimmed = code.trim();
    if (!trimmed) return;

    const id = ++lookup.current;
    const qs = new URLSearchParams({
      search: trimmed,
      limit: '20',
      isActive: 'true',
      isSystem: 'false',
    });
    try {
      const result = await api.request<LocationSearchResult>({
        path: `/locations/warehouses/${warehouseId}?${qs.toString()}`,
      });
      if (id !== lookup.current) return;

      const found = result.items.find(
        (item) => item.code === trimmed && item.id !== target.originLocationId
      );
      if (!found) {
        setNotice(`등록되지 않은 선반이에요 · ${trimmed}`);
        return;
      }

      chooseShelf({ id: found.id, code: found.code }, how);
    } catch (error) {
      if (id === lookup.current) setNotice(errorMessage(error, 'location'));
    }
  }

  const onScan = useCallback(
    (event: { code: string }) => {
      if (step === 2 && !ask) void findShelf(event.code, 'scan');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [step, ask, usual?.id]
  );
  useScanner(onScan);

  function setQuantity(next: number) {
    setPad(null);
    setQty(Math.min(pending, Math.max(1, next)));
  }

  function commitPad() {
    const typedQty = padRef.current;
    if (typedQty === null) return;
    if (typedQty > pending) setNotice(`최대 ${pending}개까지 올릴 수 있어요`);
    setQuantity(typedQty || qty);
  }

  function next() {
    setNotice(null);
    commitPad();
    setStep(2);
  }

  function back() {
    lookup.current += 1;
    setStep((s) => (s === 3 ? 2 : 1));
    setDest(null);
    setAsk(null);
    setManual(false);
    setNotice(null);
  }

  async function confirm() {
    if (!dest || busy) return;

    setBusy(true);
    setNotice(null);
    try {
      const latest = await receipt.refresh();
      if (!latest.canPutaway || latest.pendingQty < qty) {
        setPending(latest.pendingQty);
        setQty(Math.max(1, latest.pendingQty));
        setStep(1);
        setNotice(
          `입고존 대기가 ${latest.pendingQty}개로 바뀌었어요. 수량을 다시 확인해 주세요.`
        );
        return;
      }

      const result = await putaway.mutateAsync({
        lineId: target.lineId,
        toLocationId: dest.shelf.id,
        quantity: qty,
        shelfInput: dest.how,
        rememberAsUsual: canRemember && remember ? true : undefined,
        idempotencyKey: idempotencyKey.current,
        summary: workSummary([{ name: target.skuName, quantity: qty }]),
      });
      if (!mounted.current) return;

      const left = latest.pendingQty - qty;
      const done =
        `${dest.shelf.code}에 ${qty}개 적치했어요` +
        (result?.usualShelfSet === true
          ? ` · ${usualShelfNotice(dest.shelf.code)}`
          : '');
      if (left <= 0) {
        onFinished(done);
        return;
      }

      setPending(left);
      setQty(left);
      setDest(null);
      setStep(1);
      setNotice(`${done} · ${left}개 남음`);
    } catch (error) {
      if (!mounted.current) return;

      if (error instanceof ApiError && error.outcome === 'rejected')
        idempotencyKey.current = crypto.randomUUID();
      setNotice(receiptFeedback(error, 'putaway'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  useHumanKeys((key) => {
    if (key === 'Enter' && step === 1) next();
    else if (key === 'Enter' && step === 3) void confirm();
    else if (key === 'Escape') onClose();
  });

  const remaining = pending - qty;

  return (
    <div
      className={
        handheld
          ? 'flex flex-col gap-3 p-3'
          : 'grid h-full grid-cols-[1fr_320px] gap-4 p-4'
      }
    >
      {handheld ? (
        <div className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white p-4">
          <button
            type="button"
            className="text-sm text-zinc-600"
            onClick={onClose}
          >
            ← 적치 목록으로
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{target.skuName}</p>
            <p className="text-xs text-zinc-500">{target.skuCode}</p>
          </div>
          <p className="text-right text-xs text-zinc-500">
            입고존 대기
            <b className="block text-lg text-zinc-900">{pending}개</b>
          </p>
        </div>
      ) : null}
      <section
        className={cn(
          'flex flex-col gap-4 rounded-xl border border-zinc-200 bg-white',
          handheld ? 'p-4' : 'p-6'
        )}
        aria-label="적치"
      >
        <ol className="flex gap-4 text-sm">
          {STEPS.map(([label, n]) => (
            <li
              key={n}
              className={cn(
                'flex items-center gap-2',
                step === n ? 'font-semibold text-zinc-900' : 'text-zinc-400'
              )}
            >
              <span
                className={cn(
                  'grid size-6 place-items-center rounded-full text-xs',
                  step >= n ? 'bg-zinc-900 text-white' : 'bg-zinc-100'
                )}
              >
                {n}
              </span>
              {label}
            </li>
          ))}
        </ol>

        {notice ? (
          <p
            role="status"
            className="rounded-lg bg-zinc-100 px-4 py-3 text-sm text-zinc-800"
          >
            {notice}
          </p>
        ) : null}

        {step === 1 ? (
          <div className="flex flex-col items-center gap-4">
            <h2 className="text-2xl font-bold">몇 개 올릴까요?</h2>
            <p className="text-zinc-500">
              입고존에 {pending}개 기다리고 있어요 · 나눠 올려도 돼요
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="하나 빼기"
                className="size-14 rounded-xl border text-2xl"
                onClick={() => setQuantity(qty - 1)}
              >
                −
              </button>
              <button
                type="button"
                aria-label="수량 직접 입력"
                className="min-w-40 border-b-2 border-dashed border-zinc-300 px-4 py-2 text-center"
                onClick={() => (pad === null ? setPad(0) : commitPad())}
              >
                <span data-testid="put-qty" className="text-5xl font-bold">
                  {pad === null ? qty : pad || ''}
                </span>
                <span className="ml-1 text-xl">개</span>
              </button>
              <button
                type="button"
                aria-label="하나 더하기"
                className="size-14 rounded-xl border text-2xl"
                onClick={() => setQuantity(qty + 1)}
              >
                +
              </button>
              <button
                type="button"
                className="h-14 rounded-xl border px-4"
                onClick={() => setQuantity(pending)}
              >
                전부
              </button>
            </div>
            {pad !== null ? (
              <div className="w-72 space-y-2">
                <NumberPad
                  value={pad}
                  onChange={setPad}
                  getValue={() => padRef.current ?? 0}
                  keyboard
                />
                <button
                  type="button"
                  className="h-12 w-full rounded-lg bg-zinc-900 font-semibold text-white"
                  onClick={commitPad}
                >
                  완료
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className="h-14 w-full max-w-md rounded-xl bg-zinc-900 text-lg font-semibold text-white"
              onClick={next}
            >
              다음: 선반 찍기
            </button>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="flex flex-col gap-4">
            <h2 className="text-2xl font-bold">선반 바코드를 찍으세요</h2>
            <p className="text-zinc-500">찍은 선반에 {qty}개가 올라가요</p>
            {ask ? (
              <div className="rounded-xl border border-zinc-300 p-5">
                <p>
                  평소 선반은 <b>{usual?.code ?? '없어'}</b>예요
                </p>
                <p className="my-2 text-3xl font-bold">{ask.shelf.code}</p>
                <p className="text-zinc-500">찍은 이 선반에 올릴까요?</p>
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    className="h-12 flex-1 rounded-lg border"
                    onClick={() => setAsk(null)}
                  >
                    다시 찍기
                  </button>
                  <button
                    type="button"
                    className="h-12 flex-1 rounded-lg bg-zinc-900 font-semibold text-white"
                    onClick={() => toConfirm(ask)}
                  >
                    여기에 올리기
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-zinc-50 p-5">
                <p className="text-sm text-zinc-500">추천 선반</p>
                <p className="text-4xl font-bold">
                  {usual?.code ?? '정해진 선반 없음'}
                </p>
                {usual ? (
                  <p className="text-sm text-zinc-500">
                    평소 이 상품을 두는 선반
                  </p>
                ) : null}
                <form
                  className="mt-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void findShelf(typed, 'typed');
                    setTyped('');
                  }}
                >
                  <input
                    aria-label="선반 코드 입력"
                    className="h-11 w-full rounded-lg border border-zinc-300 px-3"
                    placeholder="찍히지 않으면 선반 코드를 입력하고 Enter"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </form>
              </div>
            )}
            <button
              type="button"
              className="self-start text-sm text-zinc-600 underline"
              onClick={() => setManual((open) => !open)}
            >
              {manual ? '목록 닫기' : '바코드가 안 찍혀요'}
            </button>
            {manual ? (
              <ul
                aria-label="선반 목록"
                className={cn(
                  'grid gap-2',
                  handheld ? 'grid-cols-2' : 'grid-cols-3'
                )}
              >
                {(shelves.data?.items ?? [])
                  .filter((item) => item.id !== target.originLocationId)
                  .map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="w-full rounded-lg border p-3 text-left"
                        onClick={() =>
                          chooseShelf(
                            { id: item.id, code: item.code },
                            'picked'
                          )
                        }
                      >
                        <span className="font-semibold">{item.code}</span>
                        {item.id === usual?.id ? (
                          <span className="ml-2 text-xs text-zinc-500">
                            평소 선반
                          </span>
                        ) : null}
                      </button>
                    </li>
                  ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {step === 3 && dest ? (
          <div className="flex flex-col items-center gap-3">
            <h2 className="text-2xl font-bold">이대로 올릴까요?</h2>
            <p className="text-zinc-500">
              {remaining > 0
                ? `남는 ${remaining}개는 이어서 다른 선반에 올려요`
                : '입고존 대기가 모두 끝나요'}
            </p>
            <p className="text-lg">{target.skuName}</p>
            <p className="text-5xl font-bold">
              {qty}
              <span className="text-xl"> 개</span>
            </p>
            <p className="text-4xl font-bold">{dest.shelf.code}</p>
            <span
              className={cn(
                'rounded-full px-3 py-1 text-sm',
                dest.how === 'picked'
                  ? 'bg-zinc-100 text-zinc-700'
                  : 'bg-green-50 text-green-700'
              )}
            >
              {badgeOf(dest.how, dest.shelf.id === usual?.id)}
            </span>
            {canRemember ? (
              <RememberUsualToggle
                checked={remember}
                disabled={busy}
                onChange={setRemember}
              />
            ) : null}
            <button
              type="button"
              disabled={busy}
              className="h-14 w-full max-w-md rounded-xl bg-zinc-900 text-lg font-semibold text-white disabled:opacity-50"
              onClick={() => void confirm()}
            >
              {`${dest.shelf.code}에 ${qty}개 적치 완료`}
            </button>
          </div>
        ) : null}

        {step > 1 ? (
          <button
            type="button"
            className="self-start text-sm text-zinc-600"
            onClick={back}
          >
            ← 이전 단계
          </button>
        ) : null}
      </section>

      {handheld ? null : (
        <aside className="flex flex-col gap-4">
          <div className="rounded-xl border border-zinc-200 bg-white p-4">
            <p className="font-semibold">{target.skuName}</p>
            <p className="text-xs text-zinc-500">{target.skuCode}</p>
            <p className="mt-2 text-sm">
              입고존 대기 <b className="text-lg">{pending}</b> 개
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-white p-4">
            <p className="mb-2 text-sm font-semibold">이 상품 지금 있는 곳</p>
            {here.length === 0 ? (
              <p className="text-sm text-zinc-500">선반에 있는 재고가 없어요</p>
            ) : null}
            {here.map((row) => (
              <p key={row.locationId} className="flex justify-between text-sm">
                <span>
                  <b>{row.locationCode}</b>
                  {row.locationId === usual?.id ? (
                    <span className="ml-2 text-xs text-zinc-500">
                      평소 선반
                    </span>
                  ) : null}
                </span>
                <span>{row.quantity}개</span>
              </p>
            ))}
          </div>
          <div className="rounded-xl border border-zinc-200 bg-white p-4">
            <p className="mb-2 text-sm font-semibold">이 상품 최근 기록</p>
            <StockHistoryPanel
              skuId={target.skuId}
              warehouseId={warehouseId}
              locationNames={locationNames}
            />
          </div>
        </aside>
      )}
    </div>
  );
}
