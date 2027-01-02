import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryPrefs } from '../../data/devicePrefs';
import {
  LABEL_PRINTER_KEY,
  PrinterError,
  printModeOf,
  printRaw,
  printRawLabel,
  BARCODE_LABEL_PRINTER_KEY,
  readPrinter,
  writePrinter,
  printerNameOf,
  readLabelPrinter,
  writeLabelPrinter,
} from './labelPrinter';
import { lastPrintFailed } from './printerStatus';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

describe('라벨 프린터 설정', () => {
  it('이름을 spooler:// target 으로 저장하고 되읽는다', () => {
    const prefs = createMemoryPrefs();
    writeLabelPrinter(prefs, 'XP-DT108B');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP-DT108B');
    expect(readLabelPrinter(prefs)).toBe('spooler://XP-DT108B');
  });

  it('앞뒤 공백을 지운다', () => {
    const prefs = createMemoryPrefs();
    writeLabelPrinter(prefs, '  XP-DT108B  ');
    expect(readLabelPrinter(prefs)).toBe('spooler://XP-DT108B');
  });

  it('이미 spooler:// 를 붙여 넣어도 접두어를 겹치지 않는다', () => {
    const prefs = createMemoryPrefs();
    writeLabelPrinter(prefs, ' spooler://XP-DT108B ');
    expect(readLabelPrinter(prefs)).toBe('spooler://XP-DT108B');
  });

  it('빈 이름이면 설정을 지운다', () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://OLD' });
    writeLabelPrinter(prefs, '   ');
    expect(readLabelPrinter(prefs)).toBeNull();
  });

  it('설정이 없으면 null', () => {
    expect(readLabelPrinter(createMemoryPrefs())).toBeNull();
  });

  it('printerNameOf 는 입력칸에 되돌릴 이름만 준다', () => {
    expect(printerNameOf('spooler://XP-DT108B')).toBe('XP-DT108B');
    expect(printerNameOf('')).toBe('');
  });

  it('tcp:// 대상은 그대로 저장하고 입력칸에도 그대로 돌려준다 — 스풀러가 없는 데스크톱(리눅스·macOS)용', () => {
    const prefs = createMemoryPrefs();
    writeLabelPrinter(prefs, ' tcp://127.0.0.1:9100 ');
    expect(readLabelPrinter(prefs)).toBe('tcp://127.0.0.1:9100');
    expect(printerNameOf('tcp://127.0.0.1:9100')).toBe('tcp://127.0.0.1:9100');
  });
});

describe('printRaw', () => {
  beforeEach(() => invokeMock.mockReset());

  it('텍스트를 바이트 배열로 print_raw 에 넘긴다', async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    await printRaw('spooler://XP', '^XA');
    expect(invokeMock).toHaveBeenCalledWith('print_raw', {
      target: 'spooler://XP',
      data: [94, 88, 65],
    });
  });

  it('invoke 실패는 원문을 보존한 PrinterError 로 감싼다', async () => {
    invokeMock.mockRejectedValueOnce('OpenPrinterW failed: 1801');
    const error = await printRaw('spooler://XP', '^XA').catch((e) => e);
    expect(error).toBeInstanceOf(PrinterError);
    expect((error as PrinterError).detail).toBe('OpenPrinterW failed: 1801');
  });
});

describe('출력 결과 기록(상태바 «프린터»)', () => {
  beforeEach(() => invokeMock.mockReset());

  it('보내지 못하면 실패로, 보내면 성공으로 남는다', async () => {
    invokeMock.mockRejectedValueOnce('spooler offline');
    await expect(printRaw('spooler://P', '^XA^XZ')).rejects.toBeInstanceOf(
      PrinterError
    );
    expect(lastPrintFailed()).toBe(true);
    invokeMock.mockResolvedValueOnce(undefined);
    await printRaw('spooler://P', '^XA^XZ');
    expect(lastPrintFailed()).toBe(false);
  });

  it('프린터 설정을 바꾸면 옛 프린터의 실패는 지운다', async () => {
    invokeMock.mockRejectedValueOnce('spooler offline');
    await expect(printRaw('spooler://P', '^XA^XZ')).rejects.toBeInstanceOf(
      PrinterError
    );
    writeLabelPrinter(createMemoryPrefs(), 'XP-DT108B');
    expect(lastPrintFailed()).toBe(false);
  });
});

describe('프린터 칸 둘', () => {
  beforeEach(() => invokeMock.mockReset());

  it('라벨 칸은 barcodeLabelPrinter 에 저장하고 송장 키는 건드리지 않는다', () => {
    const prefs = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://WAY' });
    writePrinter(prefs, 'label', 'TX400');
    expect(prefs.get(BARCODE_LABEL_PRINTER_KEY)).toBe('spooler://TX400');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://WAY');
    expect(readPrinter(prefs, 'waybill')).toBe('spooler://WAY');
  });

  it('라벨 칸 실패는 송장 칸 상태를 바꾸지 않는다', async () => {
    invokeMock.mockRejectedValueOnce('offline');
    await expect(printRawLabel('spooler://L', '^XA^XZ')).rejects.toBeInstanceOf(
      PrinterError
    );
    expect(lastPrintFailed('label')).toBe(true);
    expect(lastPrintFailed('waybill')).toBe(false);
  });
});

describe('인쇄 방식', () => {
  beforeEach(() => invokeMock.mockReset());

  it('드라이버를 고르면 driver:// 로 저장하고 이름만 되돌린다', () => {
    const prefs = createMemoryPrefs();
    writePrinter(prefs, 'waybill', ' XP-DT108B ', 'driver');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('driver://XP-DT108B');
    expect(printerNameOf('driver://XP-DT108B')).toBe('XP-DT108B');
  });

  it('붙여 넣은 접두어가 겹치지 않고, 고른 방식이 이긴다', () => {
    const prefs = createMemoryPrefs();
    writePrinter(prefs, 'waybill', 'driver://XP', 'driver');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('driver://XP');
    writePrinter(prefs, 'waybill', 'driver://XP', 'zpl');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP');
  });

  it('방식을 안 주면 지금처럼 spooler:// 다', () => {
    const prefs = createMemoryPrefs();
    writePrinter(prefs, 'waybill', 'XP');
    expect(prefs.get(LABEL_PRINTER_KEY)).toBe('spooler://XP');
  });

  it.each([
    [null, 'zpl'],
    ['spooler://XP', 'zpl'],
    ['tcp://10.0.0.5:9100', 'zpl'],
    ['driver://XP', 'driver'],
  ] as const)('%s 의 방식은 %s', (target, mode) => {
    expect(printModeOf(target)).toBe(mode);
  });

  it('driver 대상은 쪽마다 그림 바이트로 풀어 print_image 를 부른다', async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    await printRaw('driver://XP', `${btoa('BM1')}\n${btoa('BM\u00ff')}`);
    expect(invokeMock).toHaveBeenCalledWith('print_image', {
      target: 'driver://XP',
      pages: [
        [66, 77, 49],
        [66, 77, 255],
      ],
    });
    expect(lastPrintFailed()).toBe(false);
  });

  it('드라이버 실패도 PrinterError 와 상태바 실패로 남는다', async () => {
    invokeMock.mockRejectedValueOnce('StartPage failed: x');
    await expect(printRaw('driver://XP', btoa('BM'))).rejects.toBeInstanceOf(
      PrinterError
    );
    expect(lastPrintFailed()).toBe(true);
  });

  it.each([
    'printer resolution mismatch: printer 300dpi, label 203dpi',
    'printer paper too small: 800x400, label 800x984',
    'bad label image: too short',
  ])(
    '찍기 전 거절(%s)은 상태바의 프린터 실패로 남기지 않는다',
    async (detail) => {
      invokeMock.mockResolvedValueOnce(undefined);
      await printRaw('driver://XP', btoa('BM'));
      invokeMock.mockRejectedValueOnce(detail);
      await expect(printRaw('driver://XP', btoa('BM'))).rejects.toBeInstanceOf(
        PrinterError
      );
      expect(lastPrintFailed()).toBe(false);
    }
  );

  it('그림이 아닌 데이터는 프린터 명령을 부르지 않고 PrinterError', async () => {
    await expect(printRaw('driver://XP', '^XA^XZ')).rejects.toBeInstanceOf(
      PrinterError
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
