import { describe, expect, it } from 'vitest';
import {
  UNKNOWN_PRINTER_FAILURE,
  printerFailureReason,
  printerFailureText,
} from './labelPrinter';

describe('printerFailureReason', () => {
  it.each([
    ["cannot open printer 'XP': 1801", '프린터를 Windows 에서 찾지 못했어요'],
    ['StartDocPrinter failed: 5', 'Windows 인쇄 대기열로 보내지 못했어요'],
    ['WritePrinter failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
    [
      'spooler accepted 10 of 20 bytes',
      'Windows 인쇄 대기열로 보내지 못했어요',
    ],
    [
      'connect 10.0.0.5:9100 failed: refused',
      '네트워크 프린터에 연결하지 못했어요',
    ],
    ['resolve printer:9100 failed: x', '네트워크 프린터에 연결하지 못했어요'],
    [
      'write to 10.0.0.5:9100 failed: reset',
      '네트워크 프린터로 보내다 끊겼어요',
    ],
    ['empty printer name', '프린터 이름이 비어 있거나'],
    ['unrecognized target: foo', '프린터 이름이 비어 있거나'],
    ['spooler printing is only available on Windows', 'Windows PC 에서만'],
    ['driver printing is only available on Windows', 'Windows PC 에서만'],
    [
      'printer resolution mismatch: printer 300dpi, label 203dpi',
      '이 프린터 해상도에서는',
    ],
    [
      'printer paper too small: 800x400, label 800x984',
      '드라이버의 용지가 송장보다 작아요',
    ],
    ['bad label image: too short', '송장 그림을 읽지 못했어요'],
    ['label format mismatch', '드라이버 인쇄를 지원하지 않아요'],
    ['StartDoc failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
    ['StartPage failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
    ['StretchDIBits failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
    ['EndPage failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
    ['EndDoc failed: x', 'Windows 인쇄 대기열로 보내지 못했어요'],
  ])('%s → 현장 문장', (detail, expected) => {
    expect(printerFailureReason(detail)).toContain(expected);
  });

  it.each([
    'WritePrinter failed: x',
    'spooler accepted 10 of 20 bytes',
    'write to 10.0.0.5:9100 failed: reset',
  ])('일부만 보냈을 수 있는 실패(%s)는 종이를 먼저 확인하게 한다', (detail) => {
    const text = printerFailureReason(detail);
    expect(text).toContain('종이를 먼저 확인');
    expect(text).not.toContain('나오지 않았');
  });

  it('모르는 원문은 문장을 지어내지 않는다', () => {
    expect(printerFailureReason('something else')).toBeNull();
  });

  it('모르는 원문은 정해 둔 한국어 기본 문장으로, 원문은 섞지 않는다', () => {
    expect(printerFailureText('something else')).toBe(UNKNOWN_PRINTER_FAILURE);
    expect(printerFailureText("cannot open printer 'XP': 1801")).not.toContain(
      'cannot'
    );
  });
});
