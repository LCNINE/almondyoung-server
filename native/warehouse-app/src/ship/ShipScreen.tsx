import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { errorMessage } from '../core/data/errorMessage';
import { loadFailed } from '../core/data/loadFailed';
import { printRaw, type PrintRaw } from '../core/hardware/print/labelPrinter';
import { useScanEmit, useScanner } from '../core/hardware/scan/useScanner';
import {
  classifyInspectScan,
  inspectionGateOf,
  isNotFound,
} from '../domains/outbound/inspection';
import { newBatchSummary } from '../domains/outbound/batchStatus';
import { usePrintRequests } from '../domains/outbound/printRequests';
import {
  fetchShipmentByWaybill,
  useOutboundBatches,
} from '../domains/outbound/queries';
import type { ShipmentByWaybill } from '../domains/outbound/types';
import { WarehousePicker } from '../domains/warehouse/WarehousePicker';
import { useWarehouses } from '../domains/warehouse/useWarehouses';
import { useFeedback } from '../station/feedback/FeedbackProvider';
import { TONES, type FeedbackKind } from '../station/feedback/tones';
import { PrintRequestPanel } from '../station/outbound/PrintRequestPanel';
import type { InspectionBoxEvents } from '../station/outbound/useInspectionBox';
import {
  ShipBox,
  ShipInfo,
  type ShipBoxHandle,
  type ShipStatus,
} from './ShipBox';
import { ShipTables } from './ShipTables';
import { AccountMenu } from '../station/account/AccountMenu';
import { barPanelOpen } from '../station/useStationKeys';
import { WarehouseMenu } from './WarehouseMenu';
import { WaybillCommandPanel } from './WaybillCommandPanel';
import { Select, selectOpen } from '../core/design/Select';
import {
  AUTO_FORCE_KEY,
  VOICE_FEMALE,
  VOICE_OFF,
  readVoice,
  speak,
  writeVoice,
  type VoiceWord,
} from './voice';
import './ship.css';

const VOICE_GAP_MS = 60;

function toneLengthMs(kind: FeedbackKind): number {
  return Math.max(...TONES[kind].map((t) => t.startMs + t.durationMs));
}

const LOOKING_UP = '송장을 확인하고 있어요. 다시 찍어 주세요.';
const NOT_FOUND = '등록되지 않은 송장이에요';
const WITHDRAWING = '배치에서 빠지는 상자예요. 관리자에게 문의해 주세요.';
const NOT_STARTED =
  '아직 시작하지 않은 배치예요. 위쪽 «배치 현황»에서 «배치 시작»을 눌러 주세요.';
const WITHDRAWN = '배치에서 빠진 상자예요. 관리자에게 문의해 주세요.';
const EXCESS = '출고가 끝난 상자에 찍은 상품은 반영되지 않았어요.';

type ShipMode = 'ship' | 'recall' | 'void';

interface Alert {
  message: string;
  detail?: string;
}

interface Opened {
  box: ShipmentByWaybill;
  seq: number;
  status: ShipStatus;
}

export function ShipScreen({
  prefs = localStoragePrefs,
  print = printRaw,
}: {
  prefs?: DevicePrefs;
  print?: PrintRaw;
}) {
  const { warehouseId } = useWarehouse();
  if (!warehouseId) return <WarehousePicker />;

  return (
    <Ship
      key={warehouseId}
      warehouseId={warehouseId}
      prefs={prefs}
      print={print}
    />
  );
}

function Ship({
  warehouseId,
  prefs,
  print,
}: {
  warehouseId: string;
  prefs: DevicePrefs;
  print: PrintRaw;
}) {
  const api = useApiClient();
  const navigate = useNavigate();
  const { warehouseName, setWarehouse } = useWarehouse();
  const warehouses = useWarehouses();
  const { signal } = useFeedback();
  const emit = useScanEmit();

  const [opened, setOpened] = useState<Opened | null>(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const [alert, setAlert] = useState<Alert | null>(null);
  const [autoForce, setAutoForce] = useState(
    () => prefs.get(AUTO_FORCE_KEY) === '1'
  );
  const [voice, setVoice] = useState(() => readVoice(prefs));
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const [input, setInput] = useState('');
  const prints = usePrintRequests(warehouseId);
  const printsFailed = loadFailed(prints);
  const printCount = prints.data?.length ?? 0;
  const [printsOpen, setPrintsOpen] = useState(false);
  const created = useOutboundBatches(warehouseId, 'created', 30_000);
  const newBatches = newBatchSummary(created.data).batches;
  const [scanned, setScanned] = useState(0);
  const [mode, setMode] = useState<ShipMode>('ship');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const inputRef = useRef<HTMLInputElement>(null);
  const handle = useRef<ShipBoxHandle | null>(null);
  const busy = useRef(false);
  const commandBusy = useRef(false);
  const seq = useRef(0);

  const say = useCallback(
    (word: VoiceWord, tone: 'success' | 'error' | 'complete') => {
      signal(tone);
      speak(word, voiceRef.current, toneLengthMs(tone) + VOICE_GAP_MS);
    },
    [signal]
  );

  const sayInCommand = useCallback(
    (word: VoiceWord, tone: 'success' | 'error') => {
      if (!speak(word, voiceRef.current)) signal(tone);
    },
    [signal]
  );

  const fail = useCallback(
    (message: string, detail?: string, word: VoiceWord = '오류') => {
      setAlert({ message, detail });
      say(word, 'error');
    },
    [say]
  );

  const eventsFor = useCallback(
    (boxSeq: number): InspectionBoxEvents => ({
      onAccepted: (_line, _quantity, _barcode, remaining) => {
        if (openedRef.current?.seq !== boxSeq) return;

        if (remaining > 0) say('하나 더', 'success');
        else signal('success');
      },
      onShipped: () => {
        if (openedRef.current?.seq !== boxSeq) return;

        setOpened((current) =>
          current?.seq === boxSeq ? { ...current, status: 'shipped' } : current
        );
        say('완료', 'complete');
      },
      onRejected: (message, barcode, scannedName) =>
        fail(
          message,
          [scannedName, barcode].filter(Boolean).join(' · ') || undefined
        ),
      onWithdrawn: (barcode) => fail(WITHDRAWN, barcode),
      onExcess: () => fail(EXCESS),
    }),
    [say, fail, signal]
  );

  const onHandle = useCallback(
    (next: ShipBoxHandle | null, shipmentId: string) => {
      if (next) handle.current = next;
      else if (handle.current?.shipmentId === shipmentId) handle.current = null;
    },
    []
  );
  const canAutoForce = useCallback(() => !busy.current, []);

  const lookup = async (code: string): Promise<ShipmentByWaybill> =>
    fetchShipmentByWaybill(api, code, warehouseId);

  const show = (box: ShipmentByWaybill) => {
    const gate = inspectionGateOf(box, { warehouseId, canPrint: false });
    if (gate.kind === 'inspect') {
      seq.current += 1;
      const next: Opened = { box, seq: seq.current, status: 'inspect' };
      openedRef.current = next;
      handle.current = null;
      setOpened(next);
      speak('준비', voiceRef.current);

      return;
    }

    if (box.shipmentStatus === 'shipped')
      return fail('이미 출고된 송장이에요', box.trackingNo, '이미 발송');
    if (gate.kind === 'reject' && box.labelState === 'not_started')
      return fail(NOT_STARTED, box.trackingNo, '잘못된 송장');
    if (gate.kind === 'reject')
      return fail(gate.message, box.trackingNo, '잘못된 송장');
    if (gate.kind === 'withdraw') return fail(WITHDRAWING, box.trackingNo);
    if (gate.kind === 'withdrawn') return fail(WITHDRAWN, box.trackingNo);
  };

  const leaveCurrent = async (): Promise<boolean> => {
    const current = openedRef.current;
    if (!current || current.status === 'shipped' || !handle.current)
      return true;

    try {
      await handle.current.settle();

      return true;
    } catch (error) {
      fail(errorMessage(error, 'outbound'));

      return false;
    }
  };

  const openWaybill = async (code: string, productFallback: boolean) => {
    busy.current = true;
    try {
      const box = await lookup(code);
      if (box.shipmentId === openedRef.current?.box.shipmentId) return;
      if (await leaveCurrent()) show(box);
    } catch (error) {
      if (productFallback && isNotFound(error) && isBoxBarcode(code))
        return giveProduct(code);
      if (isNotFound(error)) return fail(NOT_FOUND, code, '잘못된 송장');
      fail(errorMessage(error, 'outbound'), code);
    } finally {
      busy.current = false;
    }
  };

  const isBoxBarcode = (code: string) =>
    openedRef.current?.box.lines.some((line) =>
      line.barcodes?.includes(code)
    ) ?? false;

  const giveProduct = (code: string) => {
    const work = handle.current;
    if (!work || work.shipmentId !== openedRef.current?.box.shipmentId)
      return fail(LOOKING_UP, code);
    if (!work.accept(code)) fail(work.blockedMessage(), code);
  };

  const onCode = (raw: string) => {
    const code = raw.trim();
    if (!code || modeRef.current !== 'ship') return;

    setAlert(null);
    if (busy.current) return fail(LOOKING_UP, code);

    const current = openedRef.current;
    if (!current || current.status === 'shipped')
      return void openWaybill(code, false);

    const kind = classifyInspectScan(code, current.box.trackingNo);
    if (kind === 'same-waybill') return;
    if (kind === 'maybe-waybill') return void openWaybill(code, true);

    giveProduct(code);
  };
  const codeRef = useRef(onCode);
  codeRef.current = onCode;
  useScanner(
    useCallback((event: { code: string }) => codeRef.current(event.code), [])
  );

  const forceOut = () => {
    if (modeRef.current !== 'ship') return;
    if (openedRef.current?.status !== 'inspect' || !handle.current) return;

    if (!handle.current.forceOut()) fail(handle.current.blockedMessage());
  };
  const forceRef = useRef(forceOut);
  forceRef.current = forceOut;

  const resetScans = async () => {
    const work = handle.current;
    if (openedRef.current?.status !== 'inspect' || !work) return;

    if (scanned === 0) {
      if (!work.idle()) return fail(work.blockedMessage());

      openedRef.current = null;
      handle.current = null;
      setOpened(null);
      setAlert(null);
      say('취소', 'success');
      inputRef.current?.focus();

      return;
    }

    const outcome = await work.reset();
    if (outcome === 'blocked') return fail(work.blockedMessage());
    if (outcome === 'failed') return;

    setAlert(null);
    say('취소', 'success');
    inputRef.current?.focus();
  };

  const changeMode = (next: ShipMode) => {
    if (next === mode) return;
    if (busy.current || commandBusy.current) return fail(LOOKING_UP);

    const work = handle.current;
    if (next !== 'ship' && openedRef.current?.status === 'inspect' && work) {
      if (!work.idle()) return fail(work.blockedMessage());

      if (scanned === 0) {
        openedRef.current = null;
        handle.current = null;
        setOpened(null);
      }
    }

    setAlert(null);
    setMode(next);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F10') {
        event.preventDefault();
        forceRef.current();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        void navigate({ to: '/' });
      }
    };
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  useEffect(() => {
    const refocus = () => {
      const active = document.activeElement;
      if (active === inputRef.current || selectOpen() || barPanelOpen()) return;

      if (!(window.getSelection()?.isCollapsed ?? true)) return;

      inputRef.current?.focus();
    };
    const timer = setInterval(refocus, 500);

    return () => clearInterval(timer);
  }, []);

  const toggleAutoForce = (on: boolean) => {
    setAutoForce(on);
    prefs.set(AUTO_FORCE_KEY, on ? '1' : '0');
  };

  const changeVoice = (name: string) => {
    setVoice(name);
    writeVoice(name, prefs);
    inputRef.current?.focus();
  };

  const inspecting = opened?.status === 'inspect';

  return (
    <div className="ship-page">
      <section
        className={`ship-card flex flex-col gap-2.5 px-3.5 py-3${mode === 'ship' ? '' : ' flex-1'}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="ship-btn ship-btn-ghost"
            onClick={() => void navigate({ to: '/' })}
          >
            ← 메뉴 <Key>Esc</Key>
          </button>
          <h1 className="m-0 mr-1.5 text-[17px] font-semibold">발송 처리</h1>
          <Divider />
          <ModeTab
            selected={mode === 'ship'}
            onClick={() => changeMode('ship')}
          >
            발송하기
          </ModeTab>
          <ModeTab
            selected={mode === 'recall'}
            onClick={() => changeMode('recall')}
          >
            발송취소
          </ModeTab>
          <ModeTab
            selected={mode === 'void'}
            onClick={() => changeMode('void')}
          >
            송장삭제
          </ModeTab>
          <span className="flex-1" />
          <button
            type="button"
            // 스캐너 끝의 Enter 가 이 단추를 누르지 않게 포커스를 받지 않는다.
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void navigate({ to: '/outbound/batches' })}
            className="ship-btn"
          >
            배치 현황{' '}
            {newBatches > 0 ? (
              <span className="font-semibold text-[#d70015]">
                새 배치 {newBatches.toLocaleString('ko-KR')}개
              </span>
            ) : null}
          </button>
          {printCount > 0 || printsFailed ? (
            <button
              type="button"
              // 스캐너 끝의 Enter 가 이 단추를 누르지 않게 포커스를 받지 않는다.
              tabIndex={-1}
              aria-expanded={printsOpen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPrintsOpen((now) => !now)}
              className="ship-btn font-semibold text-[#d70015]"
            >
              {printsFailed
                ? 'CS 출력 요청 확인 못 함'
                : `CS 출력 요청 ${printCount.toLocaleString('ko-KR')}건`}
            </button>
          ) : null}
          <AccountMenu
            className="top-[52px] right-0"
            hasWarehouses={false}
            lockedText={inspecting ? '검수를 마치면 바꿀 수 있어요' : undefined}
          />
        </div>
        {mode === 'ship' ? (
          <>
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const code = input;
                setInput('');
                emit({ code, source: 'hid', at: Date.now() });
              }}
            >
              <WarehouseMenu
                current={warehouseId}
                currentName={warehouseName ?? '창고'}
                warehouses={warehouses.data ?? []}
                disabled={inspecting}
                onPick={(w) => setWarehouse({ id: w.id, name: w.name })}
              />
              <label className="ship-scan">
                <svg
                  aria-hidden="true"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#86868b"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10" />
                </svg>
                <input
                  ref={inputRef}
                  aria-label="바코드"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="바코드"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                />
              </label>
              <button type="submit" className="ship-btn ship-btn-lg">
                확인 <Key>Enter</Key>
              </button>
              <button
                type="button"
                className="ship-btn ship-btn-lg ship-btn-default"
                disabled={!inspecting}
                onClick={forceOut}
              >
                강제출고 <Key>F10</Key>
              </button>
              <button
                type="button"
                className="ship-btn ship-btn-lg"
                disabled={!inspecting}
                onClick={() => void resetScans()}
              >
                스캔목록 삭제
              </button>
            </form>
            <div className="flex flex-wrap items-center">
              <Toggle checked={autoForce} onChange={toggleAutoForce}>
                자동강제출고
              </Toggle>
              <span className="flex-1" />
              <label className="inline-flex items-center gap-2">
                <span className="text-[13px] text-[#86868b]">음성</span>
                <Select
                  label="음성"
                  align="right"
                  value={voice === VOICE_OFF ? VOICE_OFF : VOICE_FEMALE}
                  options={[
                    { value: VOICE_FEMALE, name: '여성' },
                    { value: VOICE_OFF, name: '끄기' },
                  ]}
                  onChange={changeVoice}
                />
              </label>
            </div>
          </>
        ) : (
          <WaybillCommandPanel
            key={mode}
            command={mode}
            warehouseId={warehouseId}
            busy={commandBusy}
            onSay={sayInCommand}
          />
        )}
      </section>

      {/* 닫아도 없애지 않는다 — 보내는 중인 요청의 잠금이 풀리면 같은 송장이 두 장 나온다. */}
      <div hidden={!printsOpen} className={printsOpen ? 'contents' : undefined}>
        <PrintRequestPanel
          warehouseId={warehouseId}
          prefs={prefs}
          print={print}
        />
      </div>

      {alert ? (
        <p
          role="alert"
          className="m-0 flex items-center gap-2 px-1 text-[15px] font-semibold text-[#ff3b30]"
        >
          ⚠︎ {alert.message}
          {alert.detail ? (
            <span className="text-[14px] font-normal text-[#86868b]">
              {alert.detail}
            </span>
          ) : null}
        </p>
      ) : null}

      <div
        hidden={mode !== 'ship'}
        className={mode === 'ship' ? 'contents' : undefined}
      >
        {opened ? (
          <ShipBox
            key={`${opened.box.shipmentId}:${opened.seq}`}
            box={opened.box}
            status={opened.status}
            seq={opened.seq}
            autoForce={autoForce}
            canAutoForce={canAutoForce}
            eventsFor={eventsFor}
            onHandle={onHandle}
            onScanned={setScanned}
          />
        ) : (
          <>
            <ShipInfo status="ready" />
            <ShipTables
              rows={[]}
              totals={{ scanned: 0, ordered: 0 }}
              current={null}
            />
          </>
        )}
      </div>
    </div>
  );
}

function Key({ children }: { children: ReactNode }) {
  return (
    <span className="ml-0.5 text-[11px] font-medium opacity-60">
      {children}
    </span>
  );
}

function Divider() {
  return <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-black/15" />;
}

function ModeTab({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className="ship-btn"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Toggle({
  checked = false,
  disabled,
  title,
  onChange,
  children,
}: {
  checked?: boolean;
  disabled?: boolean;
  title?: string;
  onChange?: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="ship-toggle" title={title}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange?.(event.target.checked)}
      />
      {children}
    </label>
  );
}
