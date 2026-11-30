import { invoke } from '@tauri-apps/api/core';
import type { DevicePrefs } from '../../data/devicePrefs';
import { reportPrintOutcome, resetPrintOutcome } from './printerStatus';

/**
 * 이 PC 의 라벨 프린터 설정과 원시 인쇄(#913). 창고 XP-DT108B 는 USB 로 PC 에 물려 있어
 * 입력칸은 Windows 스풀러 이름을 받는다. `tcp://호스트:포트` 로 시작하면 raw TCP 대상으로 그대로 둔다 —
 * 스풀러가 없는 리눅스·macOS 스테이션(개발 PC)이 이 길로 출력한다.
 * 바이트는 core 가 다 만들어 준다: 여기서는 언어(ZPL/TSPL)를 모른 채 그대로 넘긴다.
 */
export type PrinterSlot = 'waybill' | 'label';
/** 송장 칸. 이름·값은 #913 그대로다 — 이미 설정된 PC 가 있다. */
export const LABEL_PRINTER_KEY = 'almondwms.labelPrinter';
/** 로케이션·SKU 바코드 라벨 칸(#1281). */
export const BARCODE_LABEL_PRINTER_KEY = 'almondwms.barcodeLabelPrinter';
const SLOT_KEY: Record<PrinterSlot, string> = {
  waybill: LABEL_PRINTER_KEY,
  label: BARCODE_LABEL_PRINTER_KEY,
};
const SPOOLER = 'spooler://';
const TCP = 'tcp://';

export const NO_LABEL_PRINTER_MESSAGE =
  '이 PC 에 라벨 프린터가 설정되지 않았어요. 설정에서 지정해 주세요.';
export const NO_PRINTER_MESSAGE =
  '이 PC 에 송장 프린터가 설정되지 않았어요. 설정에서 지정해 주세요.';
export const PRINTER_FAILURE_MESSAGE =
  '프린터로 보내지 못했어요. 전원·연결과 설정의 프린터 이름을 확인해 주세요.';

/** 인쇄 대기열이 받으면 «보냄» 이다. 종이가 나왔는지는 앱이 알 수 없다. */
export const SENT_NOT_PRINTED_NOTE = '종이가 나왔는지는 앱이 알 수 없어요';

const FAILURE_REASONS: [RegExp, string][] = [
  [
    /cannot open printer|OpenPrinter/i,
    '이 이름의 프린터를 Windows 에서 찾지 못했어요. 설정의 이름이 «프린터 및 스캐너» 이름과 같은지 확인해 주세요.',
  ],
  [
    /StartDocPrinter|StartPagePrinter|WritePrinter|spooler accepted/i,
    'Windows 인쇄 대기열로 보내다 실패했어요. 일부가 나왔을 수 있으니 종이를 먼저 확인하고, 프린터 전원과 USB 연결을 본 뒤 다시 인쇄해 주세요.',
  ],
  [
    /^(connect|resolve) .* failed|^no address for/i,
    '네트워크 프린터에 연결하지 못했어요. 프린터 주소와 전원을 확인해 주세요.',
  ],
  [
    /^write to .* failed/i,
    '네트워크 프린터로 보내다 끊겼어요. 일부가 나왔을 수 있으니 종이를 먼저 확인하고, 전원과 연결을 본 뒤 다시 인쇄해 주세요.',
  ],
  [
    /only available on Windows/i,
    '이 이름 형식은 Windows PC 에서만 쓸 수 있어요. 설정의 프린터 이름을 확인해 주세요.',
  ],
  [
    /empty printer name|empty host|unrecognized target/i,
    '설정의 프린터 이름이 비어 있거나 형식이 맞지 않아요.',
  ],
];

/** 네이티브 인쇄 오류 원문을 현장 문장으로. 모르는 원문이면 null. */
export function printerFailureReason(detail: string): string | null {
  return FAILURE_REASONS.find(([pattern]) => pattern.test(detail))?.[1] ?? null;
}

export const UNKNOWN_PRINTER_FAILURE =
  '프린터 전원·연결과 설정의 이름을 확인한 뒤 다시 인쇄해 주세요. 그래도 안 되면 관리자에게 알려 주세요.';

/** 화면에 보일 문장 — 원문은 보이지 않는다(콘솔 기록에만 남는다). */
export function printerFailureText(detail: string): string {
  return printerFailureReason(detail) ?? UNKNOWN_PRINTER_FAILURE;
}

export function readPrinter(prefs: DevicePrefs, slot: PrinterSlot): string | null {
  const target = prefs.get(SLOT_KEY[slot]);
  return target ? target : null;
}

export function writePrinter(prefs: DevicePrefs, slot: PrinterSlot, name: string): void {
  // 붙여 넣은 `spooler://` 를 벗겨야 접두어가 겹치지 않는다 — 겹치면 인쇄가 전부 실패한다.
  const bare = printerNameOf(name.trim()).trim();
  const key = SLOT_KEY[slot];
  if (!bare) prefs.remove(key);
  else prefs.set(key, bare.startsWith(TCP) ? bare : `${SPOOLER}${bare}`);
  resetPrintOutcome(slot);
}

/** 송장 칸 래퍼 — 기존 호출부가 그대로 쓴다. */
export function readLabelPrinter(prefs: DevicePrefs): string | null {
  return readPrinter(prefs, 'waybill');
}

export function writeLabelPrinter(prefs: DevicePrefs, name: string): void {
  writePrinter(prefs, 'waybill', name);
}

export function printerNameOf(target: string): string {
  return target.startsWith(SPOOLER) ? target.slice(SPOOLER.length) : target;
}

/** 프린터까지 못 간 실패. API 거절과 구별해야 배치가 «건너뛰기» 대신 «중단» 한다. */
export class PrinterError extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`printer: ${detail}`);
    this.name = 'PrinterError';
    this.detail = detail;
  }
}

export type PrintRaw = (target: string, text: string) => Promise<void>;

export function makePrintRaw(slot: PrinterSlot): PrintRaw {
  return async (target, text) => {
    try {
      await invoke('print_raw', {
        target,
        data: Array.from(new TextEncoder().encode(text)),
      });
    } catch (error) {
      // 원문은 화면에 보이지 않는다 — 지원할 때 개발자 도구에서 본다
      console.warn('print_raw failed', String(error));
      reportPrintOutcome(false, slot);
      throw new PrinterError(String(error));
    }
    reportPrintOutcome(true, slot);
  };
}

export const printRaw: PrintRaw = makePrintRaw('waybill');
export const printRawLabel: PrintRaw = makePrintRaw('label');
