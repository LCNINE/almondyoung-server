import { describe, expect, it } from 'vitest';
import { renderTestImage, testLabelFor } from './testImage';

const bytesOf = (data: string) =>
  Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

describe('시험 그림', () => {
  it('송장 크기(800×984)의 203dpi 1비트 BMP 다', () => {
    const bytes = bytesOf(renderTestImage());
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe('BM');
    expect(view.getUint32(2, true)).toBe(bytes.length);
    expect(view.getUint32(10, true)).toBe(62);
    expect([view.getInt32(18, true), view.getInt32(22, true)]).toEqual([
      800, 984,
    ]);
    expect([view.getUint16(26, true), view.getUint16(28, true)]).toEqual([
      1, 1,
    ]);
    expect([view.getInt32(38, true), view.getInt32(42, true)]).toEqual([
      8000, 8000,
    ]);
    expect(view.getUint32(46, true)).toBe(2);
    expect(bytes.length).toBe(62 + 100 * 984);
    expect(bytes.subarray(62).some((b) => b !== 0)).toBe(true);
  });

  it('대상에 맞는 시험 데이터를 고른다', () => {
    expect(testLabelFor('waybill', 'spooler://XP')).toContain('ALMOND WMS');
    expect(testLabelFor('label', 'spooler://TX')).toContain('LABEL TEST 50x30');
    expect(testLabelFor('waybill', 'driver://XP')).toBe(renderTestImage());
  });
});
