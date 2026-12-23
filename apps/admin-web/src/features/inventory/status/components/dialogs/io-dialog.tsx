'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  copiesInParts,
  useAddToLabelQueue,
} from '@/features/inventory/label-queue/hooks/use-label-queue';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import {
  useAdjustStock,
  useCreateShelf,
  useSimpleInbound,
} from '@/lib/services/inventory';
import type {
  AdjustStockDto,
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
  UsualShelfDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  ASK_ADMIN,
  CHANGED_WHILE_CHECKING,
  isPlacedRight,
  isUsualUnread,
  noShelfText,
  placedOn,
  unknownShelfText,
  useFindShelf,
  USUAL_UNREAD,
  usualShelf,
  type Placed,
} from '../../hooks/use-shelves';
import { useStockSave, type Progress } from '../../hooks/use-stock-save';
import {
  getPendingIo,
  ioName,
  leftText,
  lineText,
  pendingIoText,
  receivedText,
  scannedText,
  sendIo,
  shortLineText,
  usePendingIo,
  type IoLine,
  type IoRequest,
} from '../../utils/pending-io';
import { readToQueue, saveToQueue } from '../../utils/storage';
import {
  repeatCheckOf,
  repeatHitsOf,
  repeatTexts,
  type CreatedEvent,
} from '../../utils/repeat-check';
import { dayText, numberText } from '../../utils/stock-row';
import {
  INVALID_CELL,
  isQuantityText,
  keyRejected,
  MEMO_MAX,
  onHandRows,
  pickAdjustLocation,
  QUANTITY_CELL,
  quantityProblem,
  ResultUnknownError,
  scanIncrement,
  scannedIntoQty,
  STOCK_CHANGED,
  StockError,
  stockErrorText,
  sumQuantity,
  useRetryKeys,
} from '../../utils/stock-write';
import { LabelQueueButton } from '../toolbar/label-queue-button';
import { ShelfField } from './shelf-field';
import { ShelfHelp } from './shelf-help';

type Mistake =
  | { kind: 'no-quantity' | 'wrong-quantity' }
  | { kind: 'shelf'; skuId: string; unread?: true };

export function IoDialog({
  group,
  mode,
  warehouse,
  showCost,
  canOpenQueue = false,
  onClose,
  onDone,
}: {
  group: StockSummaryGroupDto;
  mode: 'in' | 'out';
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  showCost: boolean;
  canOpenQueue?: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const io = ioName(mode);
  const { canRun } = usePermissionCheck();
  const inbound = useSimpleInbound({ networkMode: 'always' });
  const adjust = useAdjustStock({
    networkMode: 'always',
    refreshStocks: false,
  });
  const addToQueue = useAddToLabelQueue();
  const {
    busy,
    error,
    setError,
    run,
    complete,
    assertOpen,
    markStale,
    isOpen,
    isRunning,
  } = useStockSave(`${warehouse.name} 상품 ${io}`);
  const retry = useRetryKeys();
  const saved = useRef<IoLine[]>([]);
  const knownEvents = useRef<CreatedEvent[]>([]);
  const codeInput = useRef<HTMLInputElement>(null);
  const pending = usePendingIo();
  const [tab, setTab] = useState<'each' | 'code'>('each');
  const [skus, setSkus] = useState(group.skus);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [memo, setMemo] = useState('');
  const [codeQuantity, setCodeQuantity] = useState('1');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [queueOn, setQueueOn] = useState(readToQueue);
  const [placed, setPlaced] = useState<Record<string, Placed>>({});
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const [wrongShelves, setWrongShelves] = useState<
    Record<string, { unread?: true }>
  >({});
  const optionList = useRef<HTMLDivElement>(null);
  const quantityInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const shownMistake = useRef<Mistake | null>(null);
  const findShelf = useFindShelf();
  const [ask, setAsk] = useState<{
    mode: IoRequest['mode'];
    texts: string[];
    go: () => void;
  } | null>(null);

  const canSend = (what: IoRequest['mode']) =>
    canRun(what === 'in' ? useSimpleInbound : useAdjustStock);
  const allowed = canSend(mode);

  const canQueue = mode === 'in' && canRun(useAddToLabelQueue);
  const waiting = !!pending && !(busy && !pending.unsure);
  const locked = busy || waiting;
  const note = memo.trim();

  // 저장하는 동안 잠긴 칸에는 포커스가 가지 않아, 풀린 뒤에 옮긴다.
  useEffect(() => {
    if (locked || shownMistake.current === mistake) return;

    shownMistake.current = mistake;

    if (mistake) {
      optionList.current
        ?.querySelector<HTMLInputElement>(
          mistake.kind === 'shelf'
            ? `[data-sku="${mistake.skuId}"] [data-shelf-input][aria-invalid="true"]`
            : '[aria-invalid="true"]:not([data-shelf-input])'
        )
        ?.focus();
    }
  }, [mistake, locked]);

  const placedOf = (sku: StockSummaryGroupSkuDto) =>
    placedOn(sku, placed[sku.skuId]);

  const markWrong = (wrong: Mistake) => {
    setMistake(wrong);

    if (wrong.kind !== 'shelf') return;

    setWrongShelves((now) => ({
      ...now,
      [wrong.skuId]: { unread: wrong.unread },
    }));
  };

  const markRight = (skuId: string) =>
    setWrongShelves(({ [skuId]: _, ...rest }) => rest);

  const place = (skuId: string, next: Placed) => {
    setPlaced((prev) => ({ ...prev, [skuId]: next }));

    if (next.shelf) markRight(skuId);
  };

  const refuse = (text: string, wrong: Mistake) => {
    setError('');
    markWrong(wrong);
    toast.error(text);
  };

  /** 서버에서 읽지 못한 것은 사라지지 않게 창 안에 남긴다. */
  const refuseUnread = (err: unknown, wrong: Mistake) => {
    markWrong(wrong);
    setError(stockErrorText(err));

    return null;
  };

  const isWrongQuantity = (text: string) => {
    if (!isQuantityText(text)) return true;
    if (mistake?.kind === 'wrong-quantity') return scannedIntoQty(text);

    return (
      mistake?.kind === 'no-quantity' &&
      !Object.values(quantities).some((value) => Number(value) > 0)
    );
  };

  const readUsual = async (skuId: string): Promise<UsualShelfDto> => {
    const read = await stocksClient
      .getSkuWarehouseStock(skuId, warehouse.id)
      .catch((err: unknown) => {
        throw new StockError(`${USUAL_UNREAD} ${stockErrorText(err)}`);
      });

    if (isUsualUnread(read)) {
      throw new StockError(`${USUAL_UNREAD} ${ASK_ADMIN}`);
    }

    return {
      usualShelfId: read.usualShelfId,
      usualShelfCode: read.usualShelfCode,
      canRememberUsual: read.canRememberUsual === true,
    };
  };

  /** 다른 창에서 정해진 선반이 바뀌었을 수 있어 다시 읽고, 줄마다 넣을 선반을 정한다. 하나라도 막히면 null. */
  const placeLines = async (lines: IoLine[]): Promise<IoLine[] | null> => {
    const reads = await Promise.allSettled(
      lines.map(({ skuId }) => readUsual(skuId))
    );
    const fresh = new Map<string, UsualShelfDto>();

    reads.forEach((read, index) => {
      if (read.status === 'fulfilled') {
        const { skuId } = lines[index];

        fresh.set(skuId, read.value);

        if (!wrongShelves[skuId]?.unread) return;

        if (isPlacedRight(read.value, placedOn(read.value, placed[skuId]))) {
          markRight(skuId);
        } else {
          setWrongShelves((now) => ({ ...now, [skuId]: {} }));
        }
      }
    });

    assertOpen();
    setSkus((prev) => prev.map((sku) => ({ ...sku, ...fresh.get(sku.skuId) })));

    const ready: IoLine[] = [];

    for (const [index, line] of lines.entries()) {
      const { skuId } = line;
      const wrong: Mistake = { kind: 'shelf', skuId };
      const read = reads[index];

      if (read.status === 'rejected') {
        return refuseUnread(read.reason, { ...wrong, unread: true });
      }

      const shown = skus.find((sku) => sku.skuId === skuId);
      const { text, shelf } = placedOn(read.value, placed[skuId]);

      if (!placed[skuId] && shelf?.id !== (shown && usualShelf(shown))?.id) {
        toast.error(CHANGED_WHILE_CHECKING);

        return null;
      }

      let found = shelf;

      try {
        if (!found && text.trim()) found = await findShelf(warehouse.id, text);
      } catch (err) {
        assertOpen();

        return refuseUnread(err, wrong);
      }

      assertOpen();

      if (!found && text.trim()) {
        refuse(unknownShelfText(text, canRun(useCreateShelf)), wrong);

        return null;
      }

      if (!found && usualShelf(read.value)) {
        refuse(noShelfText(line.name), wrong);

        return null;
      }

      markRight(skuId);
      ready.push({
        ...line,
        ...(found && {
          shelf: found,
          remember: read.value.canRememberUsual === true,
        }),
      });
    }

    return ready;
  };

  const applied = (lines: IoLine[]) => {
    setSkus((prev) =>
      prev.map((sku) => {
        const quantity =
          lines.find(({ skuId }) => skuId === sku.skuId)?.quantity ?? 0;

        return {
          ...sku,
          onHandQuantity:
            sku.onHandQuantity + (mode === 'in' ? quantity : -quantity),
        };
      })
    );

    if (tab === 'each') {
      saved.current.push(...lines);
      setQuantities((prev) => ({
        ...prev,
        ...Object.fromEntries(lines.map(({ skuId }) => [skuId, ''])),
      }));
    }
  };

  const post = async (request: IoRequest): Promise<CreatedEvent[]> => {
    markStale();

    if (request.mode === 'in') {
      const { lines } = await inbound.mutateAsync({
        ...request.body,
        idempotencyKey: request.key,
      });

      return lines;
    }

    const { eventId } = await adjust.mutateAsync({
      ...request.body,
      idempotencyKey: request.key,
    });

    return [{ skuId: request.body.skuId, eventId }];
  };

  const repeatCheckFor = (skuIds: string[]) =>
    repeatCheckOf(
      knownEvents.current.flatMap(({ skuId, eventId }) =>
        eventId && skuIds.includes(skuId) ? [eventId] : []
      )
    );

  const send = async (request: IoRequest) => {
    assertOpen();

    let created: CreatedEvent[];

    try {
      created = await sendIo(request, post);
    } catch (err) {
      if (keyRejected(err)) retry.done(request.body);

      throw err;
    }

    knownEvents.current.push(...created);
    retry.done(request.body);
    applied(request.lines);
  };

  const receive = async (lines: IoLine[]) => {
    const body = {
      warehouseId: warehouse.id,
      items: lines.map(({ skuId, quantity, shelf, remember }) => ({
        skuId,
        quantity,
        ...(shelf && { locationId: shelf.id }),
        ...(shelf && remember && { rememberAsUsual: true as const }),
        ...(note && { memo: note }),
      })),
      repeatCheck: repeatCheckFor(lines.map(({ skuId }) => skuId)),
    };

    await send({
      mode: 'in',
      key: retry.keyFor(body),
      warehouse,
      lines,
      body,
      toQueue: canQueue && tab === 'each' && queueOn,
      scanned: tab === 'code',
    });
  };

  const enqueue = async (lines: IoLine[]): Promise<string> => {
    const items = lines.flatMap(({ skuId, quantity }) =>
      copiesInParts(quantity).map((copies) => ({
        skuId,
        copies,
        received: true,
      }))
    );

    try {
      if (!onlineManager.isOnline()) throw new Error('offline');

      await addToQueue.mutateAsync(items);
    } catch {
      toast.error(
        '입고는 됐는데 인쇄대기에 들어갔는지 확인하지 못했어요. 인쇄대기 목록을 확인하고, 없으면 다시 넣어 "입고 없이 인쇄"로 뽑아 주세요'
      );

      return '';
    }

    const copies = items.reduce((sum, item) => sum + item.copies, 0);

    return `. 인쇄대기에 ${numberText(copies)}장 넣었어요`;
  };

  const shipBody = async (line: IoLine): Promise<AdjustStockDto> => {
    const { details } = await stocksClient.getSkuWarehouseStock(
      line.skuId,
      warehouse.id
    );
    const onHand = sumQuantity(onHandRows(details));
    const shown = skus.find((sku) => sku.skuId === line.skuId);

    if (shown && shown.onHandQuantity !== onHand) markStale();

    if (line.quantity > onHand) {
      throw new StockError(
        `${line.name} 재고가 ${numberText(onHand)}개뿐이에요`
      );
    }

    const at = pickAdjustLocation(details, undefined);

    if ('error' in at) throw new StockError(`${line.name}: ${at.error}`);

    return {
      skuId: line.skuId,
      warehouseId: warehouse.id,
      locationId: at.locationId,
      delta: -line.quantity,
      expectedQuantity: onHand,
      reason: note ? `출고 · ${note}` : '출고',
      repeatCheck: repeatCheckFor([line.skuId]),
    };
  };

  const ship = async (line: IoLine) => {
    const body = await shipBody(line);

    await send({
      mode: 'out',
      key: retry.keyFor(body),
      warehouse,
      lines: [line],
      body,
    });
  };

  /** 서버가 최근 같은 기록을 찾아 거절했으면 묻는다. 또 하겠다고 하면 그 기록은 아는 것으로 보고 go 를 부른다. */
  const askRepeat = (
    err: unknown,
    { mode, lines }: Pick<IoRequest, 'mode' | 'lines'>,
    go: (eventIds: string[]) => void
  ) => {
    const hits = repeatHitsOf(err);
    const texts = repeatTexts(hits, lines, mode);

    if (!isOpen() || texts.length === 0) return false;

    setCode('');
    setAsk({
      mode,
      texts,
      go: () => {
        knownEvents.current.push(...hits);
        go(hits.map(({ eventId }) => eventId));
      },
    });

    return true;
  };

  /** 새 키를 쓴다 — 거절된 키는 서버가 기억한다. */
  const again = (request: IoRequest, eventIds: string[]): IoRequest => {
    const key = crypto.randomUUID();
    const repeatCheck = repeatCheckOf([
      ...(request.body.repeatCheck?.knownEventIds ?? []),
      ...eventIds,
    ]);

    return request.mode === 'in'
      ? { ...request, key, body: { ...request.body, repeatCheck } }
      : { ...request, key, body: { ...request.body, repeatCheck } };
  };

  const settle = (request: IoRequest) => {
    const what = shortLineText(request.lines);
    const name = `${request.warehouse.name} ${what} ${ioName(request.mode)}가`;

    setMessage('');
    void run(async (progress) => {
      progress.label = `${request.warehouse.name} 상품 ${ioName(request.mode)}`;
      progress.current = what;

      try {
        await sendIo(request, post);
      } catch (err) {
        if (getPendingIo()) {
          throw new StockError(
            '아직 확인하지 못했어요. 잠시 뒤 다시 확인을 눌러 주세요'
          );
        }

        if (askRepeat(err, request, (ids) => settle(again(request, ids)))) {
          return;
        }

        const why = stockErrorText(err);

        toast.error(
          `${name} 반영되지 않았어요. ${why === STOCK_CHANGED ? '그 사이 재고가 바뀌었어요' : why}`
        );

        if (isOpen()) onClose();

        return;
      }

      if (request.mode === 'in' && request.scanned) {
        onDone(scannedText(request.lines));

        return;
      }

      const queued =
        request.mode === 'in' && request.toQueue
          ? await enqueue(request.lines)
          : '';

      const left = request.mode === 'in' ? leftText(request.lines) : '';

      onDone(`${name} 반영됐어요${left}${queued}`);
    });
  };

  const recheck = () => {
    const unsure = getPendingIo();

    if (!unsure || unsure.sending) return;

    settle(unsure.request);
  };

  const saveLines = (typed: IoLine[]) => {
    void run(async (progress) => {
      let queued = '';

      progress.current = lineText(typed);

      const lines = mode === 'in' ? await placeLines(typed) : typed;

      if (!lines) return;

      if (mode === 'in') {
        try {
          await receive(lines);
        } catch (err) {
          if (askRepeat(err, { mode, lines }, () => saveLines(typed))) return;

          throw err;
        }

        progress.done.push(lineText(lines));

        if (canQueue && queueOn) queued = await enqueue(lines);
      } else {
        if (lines.length > 1) {
          for (const line of lines) await shipBody(line);
        }

        for (const [index, line] of lines.entries()) {
          progress.current = lineText(lines.slice(index));

          try {
            await ship(line);
          } catch (err) {
            const left = lines.slice(index);

            if (
              askRepeat(err, { mode, lines: [line] }, () => saveLines(left))
            ) {
              if (index > 0) {
                setMessage(`${progress.done.join(', ')} ${io}했어요`);
              }

              return;
            }

            throw err;
          }

          progress.done.push(lineText([line]));
        }
      }

      complete(() =>
        onDone(
          mode === 'in'
            ? `${receivedText(saved.current)}${queued}`
            : `${lineText(saved.current)} ${io}했어요${queued}`
        )
      );
    });
  };

  const saveScanned = async (scanned: IoLine, progress: Progress) => {
    const line = { ...scanned };

    try {
      if (mode === 'in') {
        line.shelf = usualShelf(await readUsual(line.skuId)) ?? undefined;
        await receive([line]);
      } else {
        await ship(line);
      }
    } catch (err) {
      const go = () =>
        void run(async (progress) => {
          progress.current = lineText([scanned]);
          await saveScanned(scanned, progress);
        });

      if (askRepeat(err, { mode, lines: [line] }, go)) return;

      throw err;
    }

    progress.done.push(lineText([line]));
    complete(() => {
      if (mode === 'out') {
        setMessage(`${lineText([line])} ${io}했어요`);
      } else {
        toast.success(scannedText([line]));
      }
    });
  };

  const saveEach = () => {
    if (waiting || ask) return;

    const problem = quantityProblem(
      skus.map(({ skuId }) => quantities[skuId] ?? '')
    );

    if (problem) {
      if (mode === 'in') {
        refuse(problem, { kind: 'wrong-quantity' });
      } else {
        setError(problem);
      }

      return;
    }

    const lines = skus
      .map((sku) => ({
        skuId: sku.skuId,
        name: sku.skuName,
        quantity: Number(quantities[sku.skuId] || 0),
      }))
      .filter((line) => line.quantity > 0);

    if (lines.length === 0) {
      if (mode === 'in') {
        refuse('입고수량을 넣어 주세요', { kind: 'no-quantity' });
      } else {
        setError('출고수량을 넣어 주세요');
      }

      return;
    }

    setMistake(null);
    setMessage('');
    saveLines(lines);
  };

  const scan = () => {
    if (waiting) return;

    const scanned = code.trim();
    const problem = quantityProblem([codeQuantity]);

    setCode('');

    if (scanned && isRunning()) {
      setError(`앞 바코드를 처리하는 중이에요. ${scanned} 를 다시 찍어 주세요`);

      return;
    }

    if (ask) {
      setError('위 물음에 먼저 답하고, 방금 찍은 바코드는 다시 찍어 주세요');

      return;
    }

    if (problem) {
      setError(problem);

      return;
    }

    if (!scanned || isRunning()) return;

    setMessage('');

    if (!(Number(codeQuantity) > 0)) {
      setError('수량을 넣어 주세요');

      return;
    }

    void run(async (progress) => {
      progress.current = `바코드 ${scanned}`;

      const {
        items: [hit],
      } = await skusClient.getSkus({ barcode: scanned });

      if (!hit) throw new StockError(`등록되지 않은 바코드예요 ${scanned}`);

      const line: IoLine = {
        skuId: hit.id,
        name: hit.name,
        quantity: Number(codeQuantity) * scanIncrement(hit.barcodes, scanned),
      };

      progress.current = lineText([line]);
      await saveScanned(line, progress);
    });
  };

  const answer = (yes: boolean) => {
    if (!ask) return;
    if (yes && (!canSend(ask.mode) || locked || getPendingIo())) return;

    setAsk(null);
    setError('');
    codeInput.current?.focus();

    if (yes) ask.go();
  };

  const notByEnter = (event: KeyboardEvent) => {
    if (event.key === 'Enter') event.preventDefault();
  };

  const submit = () => {
    if (!allowed) return;

    if (tab === 'each') {
      saveEach();
    } else {
      scan();
    }
  };

  const enter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;

    event.preventDefault();
    submit();
  };

  const tabButton = (value: typeof tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      className={tab === value ? LIST_BUTTON_PRIMARY : LIST_BUTTON}
      disabled={busy}
      onClick={() => {
        setTab(value);
        setAsk(null);
        setError('');
        setMessage('');
        setMistake(null);
      }}
    >
      {label}
    </button>
  );

  const submitButton = (
    <button
      type="button"
      className={LIST_BUTTON_PRIMARY}
      disabled={locked || !!ask || !allowed || (tab === 'code' && !code.trim())}
      onClick={submit}
    >
      {io}하기
    </button>
  );
  const closeButton = (
    <button
      type="button"
      className={LIST_BUTTON}
      disabled={busy}
      onClick={onClose}
    >
      닫기
    </button>
  );
  const optionTable = (
    <table
      className={cn(
        LIST_TABLE,
        mode === 'in' && '[&_th]:sticky [&_th]:top-0 [&_th]:z-10'
      )}
    >
      <thead>
        <tr>
          <th scope="col">바코드번호</th>
          <th scope="col">
            위치
            {mode === 'in' && <ShelfHelp />}
          </th>
          <th scope="col">옵션이름</th>
          {showCost && <th scope="col">원가</th>}
          <th scope="col">현재재고</th>
          <th scope="col">{io}수량</th>
        </tr>
      </thead>
      <tbody>
        {skus.map((sku) => {
          const text = quantities[sku.skuId] ?? '';

          return (
            <tr key={sku.skuId} data-sku={sku.skuId}>
              <td>{sku.barcodes.join(', ') || '-'}</td>
              {mode === 'in' ? (
                <td>
                  <ShelfField
                    sku={sku}
                    warehouseId={warehouse.id}
                    label={`${sku.skuName} 위치`}
                    value={placedOf(sku).shelf}
                    text={placedOf(sku).text}
                    invalid={
                      !!wrongShelves[sku.skuId] &&
                      (wrongShelves[sku.skuId].unread ||
                        !isPlacedRight(sku, placedOf(sku)))
                    }
                    disabled={locked}
                    onText={(next) => {
                      setAsk(null);
                      place(sku.skuId, { text: next, shelf: null });
                    }}
                    onPick={(shelf, chosen) => {
                      if (chosen) setAsk(null);

                      place(sku.skuId, { text: shelf.code, shelf });
                    }}
                    onDone={() => quantityInputs.current[sku.skuId]?.focus()}
                  />
                </td>
              ) : (
                <td>{sku.shelfPosition ?? '-'}</td>
              )}
              <td>{sku.skuName}</td>
              {showCost && (
                <td className="text-right whitespace-nowrap">
                  {sku.unitCost === null
                    ? '-'
                    : `${numberText(sku.unitCost)}원`}
                </td>
              )}
              <td className="text-right whitespace-nowrap">
                {numberText(sku.onHandQuantity)} 개
              </td>
              <td className="text-center">
                <input
                  ref={(element) => {
                    quantityInputs.current[sku.skuId] = element;
                  }}
                  className={cn(
                    LIST_INPUT,
                    QUANTITY_CELL,
                    mode === 'in' && INVALID_CELL
                  )}
                  inputMode="numeric"
                  aria-label={`${sku.skuName} ${io}수량`}
                  aria-invalid={isWrongQuantity(text)}
                  value={text}
                  disabled={locked}
                  onChange={(event) => {
                    const next = event.target.value;

                    setAsk(null);
                    setQuantities((prev) => ({
                      ...prev,
                      [sku.skuId]: next,
                    }));
                  }}
                  onKeyDown={enter}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <ListDialog
      title={`상품 ${io}`}
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[860px]"
      bodyClassName={mode === 'in' ? 'flex flex-col' : undefined}
      footer={
        mode === 'in' ? (
          <div className="relative flex w-full justify-center">
            {submitButton}
            <span className="absolute right-0">{closeButton}</span>
          </div>
        ) : (
          <>
            {submitButton}
            {closeButton}
          </>
        )
      }
    >
      <div role="tablist" className="mb-3 flex gap-1">
        {tabButton('each', `개별${io}`)}
        {tabButton('code', `바코드${io}`)}
      </div>

      {pending && waiting && (
        <div role="alert">
          <Notice tone="danger">
            <NoticeLine>{pendingIoText(pending)}</NoticeLine>
            <NoticeLine>
              다시 확인을 누르면 같은 요청이라 두 번 반영되지 않아요
            </NoticeLine>
            <li className="pt-2">
              <button
                type="button"
                className={LIST_SMALL}
                disabled={pending.sending || !canSend(pending.request.mode)}
                onClick={recheck}
              >
                다시 확인
              </button>
            </li>
          </Notice>
        </div>
      )}

      {ask && (
        <div role="alert">
          <Notice tone="info">
            {ask.texts.map((text, index) => (
              <NoticeLine key={index}>
                {index < ask.texts.length - 1
                  ? text
                  : `${text} 또 ${ioName(ask.mode)}할까요?`}
              </NoticeLine>
            ))}
            <li className="flex gap-1 pt-2">
              <button
                type="button"
                className={LIST_SMALL}
                disabled={!canSend(ask.mode) || locked}
                onClick={() => answer(true)}
                onKeyDown={notByEnter}
              >
                또 {ioName(ask.mode)}
              </button>
              <button
                type="button"
                className={LIST_SMALL}
                onClick={() => answer(false)}
                onKeyDown={notByEnter}
              >
                취소
              </button>
            </li>
          </Notice>
        </div>
      )}

      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">{io}일자</th>
            <td>
              <div className="flex min-h-[26px] flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  {dayText(new Date().toISOString())} · {warehouse.name}
                </span>
                {canQueue && tab === 'each' && (
                  <label className="flex cursor-pointer items-center gap-1.5 font-bold">
                    <input
                      type="checkbox"
                      className="size-3.5 accent-[#025497]"
                      checked={queueOn}
                      disabled={locked}
                      onChange={(event) => {
                        const next = event.target.checked;

                        setQueueOn(next);
                        saveToQueue(next);
                      }}
                    />
                    바코드 인쇄대기 추가
                  </label>
                )}
                {canOpenQueue && mode === 'in' && tab === 'each' && (
                  <LabelQueueButton className={LIST_SMALL} />
                )}
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">작업메모</th>
            <td>
              <input
                className={cn(LIST_INPUT, 'w-full')}
                aria-label="작업메모"
                placeholder="(선택)"
                maxLength={MEMO_MAX}
                value={memo}
                disabled={locked}
                onChange={(event) => {
                  setMemo(event.target.value);
                  setAsk(null);
                }}
              />
            </td>
          </tr>
          {tab === 'code' && (
            <>
              <tr>
                <th scope="row">{io}수량</th>
                <td>
                  <input
                    className={cn(
                      LIST_INPUT,
                      QUANTITY_CELL,
                      mode === 'in' && INVALID_CELL,
                      'mr-2'
                    )}
                    inputMode="numeric"
                    aria-label="수량"
                    aria-invalid={!isQuantityText(codeQuantity)}
                    value={codeQuantity}
                    disabled={locked}
                    onChange={(event) => {
                      setCodeQuantity(event.target.value);
                      setAsk(null);
                    }}
                    onKeyDown={enter}
                  />
                  찍을 때마다 이 수량만큼 {io}돼요
                </td>
              </tr>
              <tr>
                <th scope="row">바코드 번호</th>
                <td>
                  <input
                    ref={codeInput}
                    autoFocus
                    readOnly={!!ask}
                    className={cn(LIST_INPUT, 'w-full')}
                    aria-label="바코드 번호"
                    placeholder="상품 바코드를 찍어 주세요"
                    value={code}
                    disabled={waiting}
                    onChange={(event) => setCode(event.target.value)}
                    onKeyDown={enter}
                  />
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>

      {tab === 'each' && (
        <>
          <p className="mt-3.5 mb-2">
            상품명 <b>{group.groupName}</b> · 공급처명{' '}
            {group.supplierName ?? '-'}
          </p>
          {mode === 'in' ? (
            <div ref={optionList} className="min-h-[120px] overflow-auto">
              {optionTable}
            </div>
          ) : (
            optionTable
          )}
        </>
      )}

      {error && (
        <p role="alert" className="mt-2.5 text-[13px] text-[#a94442]">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-2.5 text-[13px] font-bold">
          {message}
        </p>
      )}
    </ListDialog>
  );
}
