import { useEffect, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import {
  currentServerReach,
  subscribeServerReach,
} from '../../core/data/serverStatus';
import { readLabelPrinter } from '../../core/hardware/print/labelPrinter';
import {
  lastPrintFailed,
  printerStatusVersion,
  subscribePrintOutcome,
} from '../../core/hardware/print/printerStatus';
import { useWorkRuntime } from '../../core/operations/OperationContext';
import type { StoredOperation } from '../../core/operations/operationStore';
import type { TabKey } from '../keys';
import { useCurrentBatchProgress } from './batchProgress';
import { statusBarItems, unsentCount, type StatusItem } from './statusBarItems';

const NO_OPERATIONS: StoredOperation[] = [];
const noSubscribe = () => () => {};
const noOperations = () => NO_OPERATIONS;
const subscribeOnline = (listener: () => void) =>
  onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();

function useUnsentCount(): number {
  const runner = useWorkRuntime()?.runner;
  const operations = useSyncExternalStore(
    runner?.subscribe ?? noSubscribe,
    runner?.getSnapshot ?? noOperations
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (operations.length === 0) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);

    return () => clearInterval(timer);
  }, [operations]);

  return unsentCount(operations, now);
}

export function useStationStatus(
  tab: TabKey | null = null,
  prefs: DevicePrefs = localStoragePrefs
): StatusItem[] {
  // 판수가 오를 때마다 다시 그려 프린터 설정 여부(prefs)와 마지막 실패를 함께 다시 읽는다
  useSyncExternalStore(subscribePrintOutcome, printerStatusVersion);
  const printFailed = lastPrintFailed();
  const reach = useSyncExternalStore(subscribeServerReach, currentServerReach);
  // 오프라인이면 조회·스캔이 요청을 보내지 않고 멈춰 있어 마지막 도달 기록이 낡는다
  const online = useSyncExternalStore(subscribeOnline, isOnline);
  const server = online ? reach : 'down';
  const unsent = useUnsentCount();
  const batch = useCurrentBatchProgress();

  return statusBarItems({
    printer: {
      configured: readLabelPrinter(prefs) !== null,
      lastFailed: printFailed,
    },
    server,
    unsent,
    batch,
    tab,
  });
}

export function useStationTrouble(prefs?: DevicePrefs): boolean {
  return useStationStatus(null, prefs).some(
    (item) =>
      item.id !== 'batch' && (item.tone === 'bad' || item.tone === 'warn')
  );
}
