import { useCallback, useEffect, useRef, useState } from 'react';
import { BatchCards } from './BatchCards';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../../app/warehouse-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { errorMessage } from '../../core/data/errorMessage';
import { NetworkError } from '../../core/data/httpClient';
import {
  printRaw,
  readLabelPrinter,
  type PrintRaw,
} from '../../core/hardware/print/labelPrinter';
import { requestBoxChecksOpen } from '../../core/operations/boxChecks';
import { useBoxChecks } from '../../core/operations/workArea';
import {
  useHumanKeys,
  useScanEmit,
  useScanner,
} from '../../core/hardware/scan/useScanner';
import {
  batchNameOf,
  batchProgressOf,
  useBatchWorkItems,
} from '../../domains/outbound/batchStatus';
import {
  classifyInspectScan,
  inspectionGateOf,
  isNotFound,
  lineOfBarcode,
} from '../../domains/outbound/inspection';
import {
  clearLastBox,
  readLastBatch,
  writeLastBatch,
  readLastBox,
  writeLastBox,
} from '../../domains/outbound/lastBox';
import {
  fetchShipmentByWaybill,
  useOutboundBatches,
} from '../../domains/outbound/queries';
import type { ShortPickResult } from '../../domains/outbound/shortPick';
import type { ShipmentByWaybill } from '../../domains/outbound/types';
import { WarehousePicker } from '../../domains/warehouse/WarehousePicker';
import { useStationActions } from '../ActionRegistry';
import type { StationAction } from '../actions';
import { useFeedback } from '../feedback/FeedbackProvider';
import { useBatchProgress } from '../status/batchProgress';
import { modalOpen } from '../useStationKeys';
import { AfterWithdrawal } from './AfterWithdrawal';
import { INSPECTION_ACTIONS, RETURN_PUTAWAY_ACTION } from './inspectionActions';
import { InspectWork, type PendingShortPick } from './InspectWork';
import {
  workFor,
  type Alert,
  type BoxWorkHandle,
  type LastBox,
  type PrintStatus,
  type View,
  type WithdrawCause,
} from './model';
import { ScreenActions } from '../ScreenActions';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import {
  AlertLine,
  ChangeTable,
  DoneBanner,
  ManualWaybillInput,
  RecentList,
  ScanField,
  ShipmentMeta,
  WaitingBatchLine,
  type WaitingBatch,
} from './panels';
import { PrintRequestPanel } from './PrintRequestPanel';
import { RefillPanel } from './RefillPanel';
import { printWaybill } from './printWaybill';
import { pushRecent, type RecentEntry } from './recent';
import { needsReturnPutaway, useMyReturnBin } from './returnBinView';
import { WithdrawWork } from './WithdrawWork';
import {
  INTAKE_BLOCKED_MESSAGE,
  ScanWaitingError,
  UNCERTAIN_SCAN_MESSAGE,
} from './useInspectionBox';

/** 화면이 스스로 거절한 것 — 문구를 그대로 보인다(서버 오류 문구 변환을 거치지 않는다) */
class Refusal extends Error {}

const LOOKING_UP_MESSAGE = '송장을 확인하고 있어요. 다시 찍어 주세요.';
export const SCAN_NOT_SENT_MESSAGE =
  '연결이 끊겨 이 스캔은 반영하지 않았어요. 연결된 뒤 다시 찍어 주세요.';
const EXCESS_MESSAGE =
  '출고가 끝난 상자에 찍은 상품은 반영되지 않았어요. 상품을 확인해 주세요.';
const SHORT_PICKED_ELSEWHERE_MESSAGE =
  '앞 상자의 결품이 반영됐어요. 그 송장을 다시 찍어 주세요.';
const REFILLED_ELSEWHERE_MESSAGE =
  '앞 상자의 결품이 반영돼 새 송장을 출력했어요. 보충 대기예요.';
const WITHDRAWN_ELSEWHERE_MESSAGE =
  '상자를 뺐어요. 그 송장을 다시 찍어 주세요.';

const WITHDRAWN_SCAN_MESSAGE = '이미 다 뺀 상자예요. 다음 송장을 찍어 주세요.';
const NEW_WAYBILL_FIRST_MESSAGE = '새 송장을 먼저 찍어 주세요.';
export const LEFT_BATCH_MESSAGE =
  '이 상자는 배치에서 빠졌어요. 방금 찍은 상품은 담지 말고, 담아 둔 상품을 꺼내 찍어 주세요.';

/** 스테이션 F1 출고 검수(스펙 §6) — 송장 스캔 즉시 시작, 상품 스캔 = +1, 마지막 스캔 = 출고, 다음 송장 */
export function InspectionScreen({
  prefs = localStoragePrefs,
  print = printRaw,
}: {
  prefs?: DevicePrefs;
  print?: PrintRaw;
}) {
  const { warehouseId } = useWarehouse();
  if (!warehouseId) return <WarehousePicker />;
  return (
    <Inspection
      key={warehouseId}
      warehouseId={warehouseId}
      prefs={prefs}
      print={print}
    />
  );
}

function Inspection({
  warehouseId,
  prefs,
  print,
}: {
  warehouseId: string;
  prefs: DevicePrefs;
  print: PrintRaw;
}) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { signal } = useFeedback();
  const emit = useScanEmit();
  const navigate = useNavigate();
  const [view, setView] = useState<View>({ kind: 'waiting' });
  // 스캔 처리는 그려진 화면이 아니라 «정한» 화면을 본다 — go() 만 바꾼다
  const viewRef = useRef(view);
  const [alert, setAlert] = useState<Alert | null>(null);
  const [last, setLast] = useState<LastBox | null>(null);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [manual, setManual] = useState<string | null>(null);
  const [batchId, setBatchId] = useState<string | null>(
    () => readLastBox(prefs)?.batchId ?? readLastBatch(prefs)?.id ?? null
  );
  const work = useRef<BoxWorkHandle | null>(null);
  // 진행 중인 작업 수 — 결품 결과는 거절하지 않고 겹쳐 들어온다(run 의 force)
  const busy = useRef(0);
  // 같은 값을 그리기용으로 — 박스 화면이 조회·전환·출력 중에 F9 를 끈다
  const [running, setRunning] = useState(false);
  // 결과를 모르는 결품, 박스별 — 박스가 다시 마운트돼도 같은 키로 다시 보내게
  const shortPickRetries = useRef(new Map<string, PendingShortPick>()).current;
  const seq = useRef(0);
  // 빠진 박스에 찍어 거절된 상품 바코드 — 뺄 상품 화면으로 넘어갈 때 이유를 알린다
  const leftBatch = useRef<string | null>(null);
  const canPrint = readLabelPrinter(prefs) !== null;

  /**
   * 화면을 바꾸는 유일한 길. 박스 손잡이는 바로 비운다 — 새 화면이 그려지기 전(별도 태스크)에 온 상품 스캔이
   * 옛 박스의 큐로 가지 않고 «앞 스캔 확인 중» 으로 거절되게. 새 박스는 커밋 뒤 자기 손잡이를 단다
   */
  const go = (next: View) => {
    viewRef.current = next;
    work.current = null;
    setView(next);
    // 빠진 박스는 배치 분모에서 빠진다 — 어느 경로(결품·F11·뺄 상품)로 왔든 상태바가 바로 따라오게
    if (next.kind === 'withdrawn')
      void queryClient.invalidateQueries({ queryKey: ['batch-work-items'] });
  };

  // 상태바의 배치 진행(스펙 §5.5) — 마지막으로 연 박스의 배치
  const batches = useOutboundBatches(warehouseId, 'picking');
  const batchItems = useBatchWorkItems(batchId);
  const batch = batches.data?.find((b) => b.id === batchId);
  // 시작만 한 배치는 진행 중 목록에 없다 — 배치 현황이 남긴 번호·이름으로 보인다
  const saved = readLastBatch(prefs);
  const label = batch
    ? { code: batch.batchNumber, name: batchNameOf(batch) }
    : saved && saved.id === batchId
      ? { code: saved.batchNumber, name: saved.name }
      : null;
  const counted =
    label && batchItems.data
      ? batchProgressOf(label.code, batchItems.data)
      : null;
  useBatchProgress(counted);
  const waitingBatch: WaitingBatch | null =
    label && counted && counted.done < counted.total
      ? { ...counted, name: label.name }
      : null;

  const note = useCallback(
    (entry: Omit<RecentEntry, 'id' | 'at'>) =>
      setRecent((list) => pushRecent(list, { ...entry, at: Date.now() })),
    []
  );
  const reject = useCallback(
    (message: string, detail?: string, item?: string, unapplied?: boolean) => {
      setAlert({ message, detail, item, unapplied });
      signal('error');
      note({
        kind: 'error',
        text: item && detail ? `${item} ${detail}` : (detail ?? message),
      });
    },
    [signal, note]
  );

  const lookup = (code: string) =>
    fetchShipmentByWaybill(api, code, warehouseId);
  /** 하던 박스를 다시 열지 못했다 — 그 박스의 배치 대신 배치 현황이 남긴 배치를 본다 */
  const forgetRestoredBox = () => {
    clearLastBox(prefs);
    setBatchId(readLastBatch(prefs)?.id ?? null);
  };
  const printFor = async (shipmentId: string): Promise<PrintStatus> => {
    const outcome = await printWaybill({ api, print, prefs }, shipmentId);
    void queryClient.invalidateQueries({ queryKey: ['waybill-label-states'] });
    return outcome.ok
      ? { kind: 'printed' }
      : { kind: 'failed', message: outcome.message };
  };
  /** 출력 결과를 그 박스의 새 송장 화면에 싣는다 — 그 사이 다른 화면으로 갔으면 버린다 */
  const settlePrint = (shipmentId: string, status: PrintStatus) => {
    const current = viewRef.current;
    if (current.kind === 'reprint' && current.box.shipmentId === shipmentId)
      go({ ...current, print: status });
  };

  /**
   * 한 번에 하나 — 조회·전환·내려놓기가 겹치면 뒤의 것을 거절한다. force 는 이미 서버에 반영된 결과(결품)를 받는 쪽이다 —
   * 거절하면 반영된 일이 화면에서 사라지므로 겹쳐도 돈다
   */
  const run = async (task: () => Promise<void>, force = false) => {
    if (busy.current > 0 && !force) {
      reject(LOOKING_UP_MESSAGE);
      return;
    }
    busy.current += 1;
    setRunning(true);
    try {
      await task();
    } catch (error) {
      reject(
        error instanceof Refusal
          ? error.message
          : errorMessage(error, 'outbound')
      );
    } finally {
      busy.current -= 1;
      setRunning(busy.current > 0);
    }
  };

  /**
   * 든 박스의 앞 스캔을 다 보낸다. 결과를 모르는 스캔이 남으면 그 박스는 확인할 일로 넘기고 내려놓는다 — 스캔은 저장돼 있어
   * 박스를 다시 열거나 상태바 «확인할 일» 에서 같은 키로 다시 맞춘다. 저장하지 못한 스캔·연결 대기는 거절한다.
   * 상품과 달리 workFor 로 거르지 않는다 — 걸린 손잡이가 옛 박스 것이면 그 박스의 큐를 비우는 것이 맞다(새 박스의 큐는 아직 비었다)
   */
  const settleWork = async () => {
    const current = viewRef.current;
    let outcome: Awaited<ReturnType<BoxWorkHandle['settle']>>;
    try {
      outcome = await work.current?.settle();
    } catch (error) {
      throw new Refusal(
        error instanceof ScanWaitingError
          ? error.message
          : UNCERTAIN_SCAN_MESSAGE
      );
    }
    if (outcome === 'checking' && current.kind === 'inspect')
      note({ kind: 'check', text: current.box.trackingNo });
  };

  /** 조회 결과로 화면을 정한다(스펙 §6.2). quiet 는 하던 박스 복구 — 거절이면 조용히 대기로 */
  const show = async (
    found: ShipmentByWaybill,
    quiet = false,
    announce = true,
    why?: WithdrawCause
  ) => {
    const gate = inspectionGateOf(found, { warehouseId, canPrint });
    // 같은 상자를 다시 찍어 다시 그려도 이 화면에서 본 까닭(결품)은 이어 간다
    const current = viewRef.current;
    const cause =
      why ??
      ((current.kind === 'withdraw' || current.kind === 'withdrawn') &&
      current.box.shipmentId === found.shipmentId
        ? current.cause
        : undefined);
    if (gate.kind === 'reject') {
      if (quiet) forgetRestoredBox();
      else reject(gate.message, found.trackingNo);
      return;
    }
    setAlert(null);
    setLast(null);
    if (found.batchId) setBatchId(found.batchId);
    if (announce) {
      note({ kind: 'waybill', text: found.trackingNo });
      signal('success');
    }
    if (gate.kind === 'withdrawn') {
      clearLastBox(prefs);
      go({
        kind: 'withdrawn',
        box: found,
        seq: ++seq.current,
        exitTo: found.exitTo,
        cause,
      });
      return;
    }
    if (gate.kind === 'withdraw') {
      writeLastBox(prefs, found);
      go({ kind: 'withdraw', box: found, seq: ++seq.current, cause });

      const scanned = leftBatch.current;
      leftBatch.current = null;

      if (scanned !== null) {
        reject(LEFT_BATCH_MESSAGE, scanned);
      }

      return;
    }
    if (gate.kind === 'reprint') {
      clearLastBox(prefs);
      go({
        kind: 'reprint',
        box: found,
        changes: gate.changes,
        print: { kind: 'printing' },
      });
      const status = await printFor(found.shipmentId);
      settlePrint(found.shipmentId, status);
      if (status.kind === 'printed')
        note({ kind: 'printed', text: found.trackingNo });
      else signal('error');
      return;
    }
    writeLastBox(prefs, found);
    go({ kind: 'inspect', box: found, seq: ++seq.current });
  };

  const refreshedBatchItem = useRef<{ view: View; updatedAt: number } | null>(
    null
  );

  useEffect(() => {
    const current = viewRef.current;
    const item = batchItems.data?.find(
      (entry) =>
        current.kind === 'inspect' &&
        entry.shipmentId === current.box.shipmentId
    );

    if (
      current.kind !== 'inspect' ||
      (item?.status !== 'withdrawing' && item?.status !== 'excluded') ||
      busy.current > 0 ||
      running ||
      (refreshedBatchItem.current?.view === current &&
        refreshedBatchItem.current.updatedAt === batchItems.dataUpdatedAt)
    ) {
      return;
    }

    refreshedBatchItem.current = {
      view: current,
      updatedAt: batchItems.dataUpdatedAt,
    };

    void run(async () => {
      await settleWork();

      if (viewRef.current !== current) {
        return;
      }

      const found = await lookup(current.box.trackingNo);

      if (
        viewRef.current === current &&
        (found.labelState === 'withdrawing' || found.labelState === 'withdrawn')
      ) {
        await show(found, false, false);
      }
    });
  });

  // 창으로 돌아오면 바로 다시 본다 — 뒤에 있는 동안 10초 확인이 늦거나 멈춰, 빠진 상자가 옛 화면으로 남는다
  const refetchBatchItems = batchItems.refetch;
  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState === 'visible') void refetchBatchItems();
    };

    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);

    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [refetchBatchItems]);

  /**
   * 상품을 찍었는데 그 사이 박스가 배치에서 빠졌다 — 다시 조회해 뺄 상품 화면으로 넘기고 이유를 알린다.
   * 이미 다른 조회가 돌고 있으면(배치 확인이 먼저 알아챘다) 그 조회가 화면을 바꿀 때 이유를 싣는다
   */
  const onWithdrawnWhileScanning = (
    box: ShipmentByWaybill,
    barcode: string
  ) => {
    if (!inspecting(box.shipmentId)) {
      reject(LEFT_BATCH_MESSAGE, barcode);
      return;
    }

    leftBatch.current = barcode;

    if (busy.current > 0) {
      return;
    }

    void run(async () => {
      await settleWork();
      await show(await lookup(box.trackingNo), false, false);
    });
  };

  const open = (code: string) => run(async () => show(await lookup(code)));

  /** 상품을 든 박스로. 정한 화면의 손잡이가 없으면(새 화면이 아직 안 그려졌다·옛 박스의 손잡이) 받지 않는다 */
  const giveProduct = (code: string) => {
    const own = workFor(viewRef.current, work.current);
    if (!own) {
      reject(INTAKE_BLOCKED_MESSAGE, code);
      return;
    }
    setAlert(null);
    own.accept(code);
  };

  /** 박스를 든 채 찍은 송장(U13) — 앞 상품 스캔을 다 보낸 뒤 내려놓고 연다. 송장이 아니었으면(404) 상품으로 넘긴다 */
  const switchTo = (
    code: string,
    kind: 'same-waybill' | 'maybe-waybill',
    current: ShipmentByWaybill
  ) =>
    run(async () => {
      // 연결 전엔 어차피 내려놓을 수 없다 — 응답 없는 조회를 기다리지 않는다
      if (work.current?.waitingForNetwork?.()) await settleWork();
      let found: ShipmentByWaybill | null = null;
      if (kind === 'maybe-waybill') {
        try {
          found = await lookup(code);
        } catch (error) {
          // 상품 스캔은 아직 큐에 넣지 않았다 — 저장도 전송도 안 된 입력이다
          if (error instanceof NetworkError) {
            reject(SCAN_NOT_SENT_MESSAGE, code);
            workFor(viewRef.current, work.current)?.connectionLost?.();
            return;
          }
          if (!isNotFound(error)) throw error;
          giveProduct(code);
          return;
        }
      }
      await settleWork();
      // 같은 박스면 방금 보낸 스캔까지 반영된 진행으로 다시 연다 — 몇 번을 찍어도 서버는 바뀌지 않는다(§6.2)
      if (found === null || found.shipmentId === current.shipmentId)
        found = await lookup(code);
      await show(found);
    });

  /** Esc 내려놓기 — «아무것도 작업 중이 아닌 초기 상태»(U13). 찍은 수량은 서버에 남는다 */
  const putDown = () =>
    run(async () => {
      await settleWork();
      clearLastBox(prefs);
      setAlert(null);
      go({ kind: 'waiting' });
    });

  const onScan = (code: string) => {
    // 결품 창이 열려 있다 — 창의 키만 받는다. 스캐너의 Enter 가 창을 확정하지 않는다(사람 키 채널이 거른다)
    if (modalOpen()) {
      signal('error');
      return;
    }
    setManual(null);
    workFor(viewRef.current, work.current)?.disarm();
    const current = viewRef.current;
    if (current.kind === 'withdrawn') {
      void run(async () => {
        try {
          await show(await lookup(code));
        } catch (error) {
          if (!isNotFound(error)) throw error;
          reject(WITHDRAWN_SCAN_MESSAGE, code);
        }
      });
      return;
    }
    if (current.kind === 'reprint') {
      // 새 송장을 기다리는 중 — 상품을 찍었으면 «운송장을 찾을 수 없어요» 대신 할 일을 다시 말한다.
      // 송장과 길이가 같은 상품 바코드(12자리)도 있어 이 상자의 상품 바코드인지도 본다
      void run(async () => {
        try {
          await show(await lookup(code));
        } catch (error) {
          // 출력이 실패했으면 찍을 새 송장이 없다 — 다시 출력하라는 큰 칸이 이미 떠 있으니 원래 거절대로
          if (
            !isNotFound(error) ||
            current.print.kind === 'failed' ||
            (classifyInspectScan(code, current.box.trackingNo) !== 'product' &&
              lineOfBarcode(current.box.lines, code) === null)
          )
            throw error;
          reject(NEW_WAYBILL_FIRST_MESSAGE, code);
        }
      });
      return;
    }
    if (current.kind !== 'inspect' && current.kind !== 'withdraw') {
      void open(code);
      return;
    }
    const kind = classifyInspectScan(code, current.box.trackingNo);
    if (kind !== 'product') {
      void switchTo(code, kind, current.box);
      return;
    }
    if (busy.current) {
      reject(LOOKING_UP_MESSAGE, code);
      return;
    }
    giveProduct(code);
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback((event: { code: string }) => scanRef.current(event.code), [])
  );

  // §5.6 — 송장 대기에서 사람이 숫자를 치면 직접 입력칸이 열린다(송장 바코드가 훼손됐을 때).
  // 오류가 떠 있으면 빨간 칸이 입력칸 자리를 차지하므로 함께 지운다
  useHumanKeys(
    view.kind === 'waiting' && manual === null
      ? (key: string) => {
          if (!/^\d$/.test(key)) return;
          setAlert(null);
          setManual(key);
        }
      : null
  );

  // 하던 박스는 다시 그려질 때 다시 연다(재시작·탭 이동) — 그 박스의 저장된 스캔이 이어서 재생된다.
  // main.tsx 가 StrictMode 라 effect 가 두 번 돈다 — 한 번만 돌게 꺼내 쓰고 비운다
  const restoreOnce = useRef<(() => void) | null>(() => {
    const saved = readLastBox(prefs);
    if (!saved) return;
    void run(async () => {
      try {
        await show(await lookup(saved.trackingNo), true);
      } catch {
        forgetRestoredBox();
      }
    });
  });
  useEffect(() => {
    const restore = restoreOnce.current;
    restoreOnce.current = null;
    restore?.();
  }, []);

  /** 지금 이 박스를 검수 중인가 — 결품·박스 빼기 결과가 늦게 와도 다른 박스의 화면을 뺏지 않게 */
  const inspecting = (shipmentId: string) => {
    const current = viewRef.current;
    return current.kind === 'inspect' && current.box.shipmentId === shipmentId;
  };

  /**
   * 박스 화면이 내는 거절. 화면이 아직 그 박스면 알리고, 다른 박스로 넘어간 뒤 늦게 온 것(박스 빼기 실패)이면
   * 든 박스에 빨간 칸·오류음을 내지 않고 최근 목록에만 적는다
   */
  const boxAlert =
    (box: ShipmentByWaybill) =>
    (message: string, detail?: string, item?: string, unapplied?: boolean) => {
      const current = viewRef.current;
      if (
        current.kind !== 'waiting' &&
        current.box.shipmentId === box.shipmentId
      )
        reject(message, detail, item, unapplied);
      else note({ kind: 'error', text: `${box.trackingNo} ${message}` });
    };

  const onShipped = (
    box: ShipmentByWaybill,
    final: { name: string; quantity: number } | null
  ) => {
    clearLastBox(prefs);
    signal('complete');
    if (final) note({ kind: 'scan', text: final.name, qty: final.quantity });
    note({ kind: 'shipped', text: box.trackingNo });
    setLast({ kind: 'shipped', trackingNo: box.trackingNo });
    setAlert(null);
    go({ kind: 'waiting' });
  };

  /**
   * 박스 빼기(F11) 뒤 — 송장을 다시 조회해 화면을 정한다(뺄 상품·빠진 박스). 빼기는 반영됐다. 응답을 기다리는 사이 다른 박스를
   * 들었거나 화면이 다른 일 중이면 화면은 두고 알린다 — 다른 박스의 화면을 뺏으면 든 박스의 상품이 앞 박스의 되돌림으로 간다
   */
  const reopen = (box: ShipmentByWaybill) => {
    if (busy.current > 0 || !inspecting(box.shipmentId)) {
      reject(WITHDRAWN_ELSEWHERE_MESSAGE, box.trackingNo);
      return;
    }
    void run(async () => {
      await settleWork();
      // 같은 박스를 다시 그리기만 한다 — 송장 줄은 처음 찍었을 때 이미 있다
      await show(await lookup(box.trackingNo), false, false);
      signal('success');
    });
  };

  /** F12 — 든 박스의 송장을 다시 뽑는다 */
  const reprintBox = (box: ShipmentByWaybill) =>
    run(async () => {
      const status = await printFor(box.shipmentId);
      if (status.kind === 'failed') {
        reject(status.message);
        return;
      }
      note({ kind: 'printed', text: box.trackingNo });
      signal('success');
    });

  /**
   * 결품 결과(스펙 §7.2) — 채움이면 새 송장 자동 출력 + 송장 대기(박스는 보충 대기), 아니면 다시 조회해 뺄 상품·빠진 박스로.
   * 이미 반영된 결과라 겹쳐도 받는다(force). 그 사이 다른 박스가 열렸으면 화면은 두고 알린다 — 채움이면 새 송장은 뽑는다
   */
  const onShortPicked = (box: ShipmentByWaybill, result: ShortPickResult) =>
    run(async () => {
      void queryClient.invalidateQueries({ queryKey: ['outbound-refills'] });
      void queryClient.invalidateQueries({ queryKey: ['batch-work-items'] });
      if (!inspecting(box.shipmentId)) {
        if (result.outcome !== 'refilled') {
          reject(SHORT_PICKED_ELSEWHERE_MESSAGE, box.trackingNo);
          return;
        }
        const status = await printFor(box.shipmentId);
        if (status.kind === 'printed')
          note({ kind: 'printed', text: box.trackingNo });
        reject(
          status.kind === 'failed'
            ? status.message
            : REFILLED_ELSEWHERE_MESSAGE,
          box.trackingNo
        );
        return;
      }
      if (result.outcome !== 'refilled') {
        await show(await lookup(box.trackingNo), false, false, 'short-pick');
        signal('success');
        return;
      }
      clearLastBox(prefs);
      const nameOf = (skuId: string) =>
        box.lines.find((line) => line.skuId === skuId)?.skuName ?? skuId;
      const items = result.refills.map((refill) => ({
        locationCode: refill.locationCode,
        name: nameOf(refill.skuId),
        qty: refill.qty,
      }));
      setAlert(null);
      go({ kind: 'waiting' });
      setLast({
        kind: 'refilled',
        trackingNo: box.trackingNo,
        shipmentId: box.shipmentId,
        items,
        print: { kind: 'printing' },
      });
      signal('success');
      const status = await printFor(box.shipmentId);
      setLast((current) =>
        current?.kind === 'refilled' && current.shipmentId === box.shipmentId
          ? { ...current, print: status }
          : current
      );
      if (status.kind === 'printed')
        note({ kind: 'printed', text: box.trackingNo });
      else signal('error');
    }, true);

  /** 결품이 확정 거절됐다 — 박스를 다시 조회해 새 수량으로 다시 그린 뒤 사유를 보인다(«다시 F9» 가 같은 낡은 수량으로 열리지 않게) */
  const onShortPickRefused = (box: ShipmentByWaybill, message: string) => {
    if (busy.current > 0 || !inspecting(box.shipmentId)) {
      reject(message);
      return;
    }
    void run(async () => {
      // 다시 그리지 못해도(조회 실패·확인 못 한 스캔) 거절 사유가 먼저다 — 다음 F9 가 다시 거절되면 그때 또 다시 조회한다
      await settleWork()
        .then(async () => show(await lookup(box.trackingNo), false, false))
        .catch(() => {});
      reject(message);
    });
  };

  /** 송장 대기의 F12 — 방금 채운 박스의 송장을 다시 뽑는다(자동 출력이 실패했을 때, 목업 ①) */
  const reprintLast = () =>
    run(async () => {
      if (last?.kind !== 'refilled') return;
      const target = last;
      setLast({ ...target, print: { kind: 'printing' } });
      const status = await printFor(target.shipmentId);
      setLast((current) =>
        current?.kind === 'refilled' && current.shipmentId === target.shipmentId
          ? { ...current, print: status }
          : current
      );
      if (status.kind === 'printed')
        note({ kind: 'printed', text: target.trackingNo });
      else signal('error');
    });

  const reprintView = () =>
    run(async () => {
      const current = viewRef.current;
      if (current.kind !== 'reprint') return;
      // 지난 거절은 지난 송장 때의 일이다 — 다시 뽑는 동안·실패했을 때 남기지 않는다
      setAlert(null);
      go({ ...current, print: { kind: 'printing' } });
      const status = await printFor(current.box.shipmentId);
      settlePrint(current.box.shipmentId, status);
      if (status.kind === 'printed')
        note({ kind: 'printed', text: current.box.trackingNo });
      else signal('error');
    });

  const putDownAction: StationAction = {
    ...INSPECTION_ACTIONS.putDown,
    enabled: true,
    run: () => void putDown(),
  };
  const returnBin = useMyReturnBin(
    warehouseId,
    view.kind === 'withdrawn' ? view.seq : null
  );
  const boxCheckCount = useBoxChecks().length;
  const toReturnPutaway: StationAction = {
    ...RETURN_PUTAWAY_ACTION,
    enabled: true,
    run: () => void navigate({ to: '/returns/putaway' }),
  };
  const actions: StationAction[] =
    view.kind === 'reprint'
      ? [
          {
            ...INSPECTION_ACTIONS.reprint,
            label: '다시 출력',
            enabled: canPrint && view.print.kind !== 'printing',
            run: () => void reprintView(),
          },
          putDownAction,
        ]
      : view.kind === 'withdraw'
        ? [putDownAction]
        : view.kind === 'withdrawn'
          ? needsReturnPutaway(returnBin)
            ? [toReturnPutaway, putDownAction]
            : [putDownAction]
          : view.kind === 'waiting'
            ? [
                ...(boxCheckCount > 0
                  ? [
                      {
                        ...INSPECTION_ACTIONS.boxChecks,
                        enabled: true,
                        run: requestBoxChecksOpen,
                      },
                    ]
                  : []),
                ...(last?.kind === 'refilled'
                  ? [
                      {
                        ...INSPECTION_ACTIONS.reprint,
                        enabled: canPrint && last.print.kind !== 'printing',
                        run: () => void reprintLast(),
                      },
                    ]
                  : []),
              ]
            : [];
  useStationActions(actions);

  switch (view.kind) {
    case 'inspect':
      return (
        <InspectWork
          key={`${view.box.shipmentId}:${view.seq}`}
          box={view.box}
          seq={view.seq}
          handleRef={work}
          alert={alert}
          recent={recent}
          onAlert={boxAlert(view.box)}
          onScanned={(name, quantity) => {
            setAlert(null);
            signal('success');
            note({ kind: 'scan', text: name, qty: quantity });
          }}
          onShipped={onShipped}
          onExcess={() => reject(EXCESS_MESSAGE)}
          onWithdrawn={onWithdrawnWhileScanning}
          onPutDown={() => void putDown()}
          canPrint={canPrint}
          onReopen={reopen}
          onReprint={(box) => void reprintBox(box)}
          warehouseId={warehouseId}
          parentBusy={running}
          shortPickRetries={shortPickRetries}
          onShortPicked={(box, result) => void onShortPicked(box, result)}
          onShortPickRefused={onShortPickRefused}
          batchPlace={counted && view.box.batchId === batchId ? counted : null}
        />
      );
    case 'reprint':
      return (
        <WorkFrame
          scan={<ScanField placeholder="새 송장을 스캔해 주세요" />}
          meta={
            <ShipmentMeta
              work="출고"
              trackingNo={view.box.trackingNo}
              recipient={view.box.recipientMasked}
              carrier={view.box.carrier}
              ownerName={view.box.ownerName}
              split={view.box.split}
            />
          }
          sentence={
            <>
              <WorkSentence
                note={
                  view.print.kind === 'failed'
                    ? undefined
                    : '옛 송장은 버리고 새 송장을 찍으세요'
                }
              >
                {view.print.kind === 'printing'
                  ? '새 송장 출력 중'
                  : view.print.kind === 'failed'
                    ? '새 송장을 다시 출력해 주세요'
                    : '새 송장 출력됨'}
              </WorkSentence>
              <AlertLine
                alert={
                  alert ??
                  (view.print.kind === 'failed'
                    ? { message: view.print.message }
                    : null)
                }
              />
            </>
          }
          list={
            view.changes.length > 0 ? (
              <ChangeTable changes={view.changes} />
            ) : null
          }
          side={<RecentList entries={recent} grow />}
          actions={
            <ScreenActions
              ids={[
                INSPECTION_ACTIONS.reprint.id,
                INSPECTION_ACTIONS.putDown.id,
              ]}
            />
          }
        />
      );
    case 'withdraw':
      return (
        <WithdrawWork
          key={`${view.box.shipmentId}:${view.seq}`}
          box={view.box}
          seq={view.seq}
          handleRef={work}
          cause={view.cause}
          alert={alert}
          recent={recent}
          onAlert={boxAlert(view.box)}
          onRemoved={(label) => {
            setAlert(null);
            signal('success');
            note({ kind: 'returned', text: label, qty: 1 });
          }}
          onDone={(box, exitTo) => {
            clearLastBox(prefs);
            signal('complete');
            setAlert(null);
            go({
              kind: 'withdrawn',
              box,
              seq: ++seq.current,
              exitTo,
              cause: view.cause,
            });
          }}
        />
      );
    case 'withdrawn':
      return (
        <WorkFrame
          scan={<ScanField placeholder="다음 송장을 스캔해 주세요" />}
          meta={
            <ShipmentMeta
              work="출고"
              trackingNo={view.box.trackingNo}
              recipient={view.box.recipientMasked}
              carrier={view.box.carrier}
              ownerName={view.box.ownerName}
            />
          }
          sentence={
            <>
              <WorkSentence
                note={
                  view.cause === 'short-pick'
                    ? '결품을 등록해 이 상자는 배치에서 빠졌어요. 송장은 버리고 다음 송장을 찍어 주세요.'
                    : '다 뺐어요. 이 상자는 배치에서 빠졌어요. 송장은 버리고 다음 송장을 찍어 주세요.'
                }
              >
                빠진 상자
              </WorkSentence>
              <AlertLine alert={alert} />
            </>
          }
          list={<AfterWithdrawal bin={returnBin} exitTo={view.exitTo} />}
          side={<RecentList entries={recent} grow />}
          actions={
            <ScreenActions
              ids={[RETURN_PUTAWAY_ACTION.id, INSPECTION_ACTIONS.putDown.id]}
            />
          }
        />
      );
    default:
      return (
        <WorkFrame
          scan={
            <ScanField placeholder="송장번호 입력 또는 스캔">
              {manual !== null ? (
                <ManualWaybillInput
                  initial={manual}
                  onClose={() => setManual(null)}
                  onSubmit={(code) => {
                    setManual(null);
                    // 버스로 보낸다 — 명령 바코드면 셸이, 아니면 위 onScan 이 송장으로 연다
                    emit({ code, source: 'hid', at: Date.now() });
                  }}
                />
              ) : null}
            </ScanField>
          }
          meta={
            <>
              <span className="font-semibold">출고</span>
              {waitingBatch ? (
                <>
                  <span className="mx-1.5 text-[#a1a1aa]">·</span>
                  <WaitingBatchLine batch={waitingBatch} />
                </>
              ) : null}
            </>
          }
          sentence={
            <>
              <WorkSentence>송장을 찍으세요</WorkSentence>
              <AlertLine alert={alert} />
            </>
          }
          list={
            <BatchCards
              warehouseId={warehouseId}
              currentId={batchId}
              onPick={(picked) => {
                writeLastBatch(prefs, {
                  id: picked.id,
                  batchNumber: picked.batchNumber,
                  name: batchNameOf(picked),
                });
                setBatchId(picked.id);
              }}
            />
          }
          side={
            <>
              {last ? <DoneBanner last={last} /> : null}
              <PrintRequestPanel
                warehouseId={warehouseId}
                prefs={prefs}
                print={print}
              />
              <RefillPanel warehouseId={warehouseId} />
              <RecentList entries={recent} grow />
            </>
          }
          actions={
            <ScreenActions
              ids={[
                INSPECTION_ACTIONS.boxChecks.id,
                INSPECTION_ACTIONS.reprint.id,
              ]}
            />
          }
        />
      );
  }
}
