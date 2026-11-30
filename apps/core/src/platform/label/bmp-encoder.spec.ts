import { encodeBmp } from './bmp-encoder';
import { createBitmap, setBit } from './label-model';

describe('encodeBmp', () => {
  it('1비트 BMP 머리말에 크기와 해상도를 싣는다', () => {
    const bmp = encodeBmp(createBitmap(800, 984));
    expect(bmp.toString('ascii', 0, 2)).toBe('BM');
    expect(bmp.readUInt32LE(2)).toBe(bmp.length);
    expect(bmp.readUInt32LE(10)).toBe(62);
    expect(bmp.readInt32LE(18)).toBe(800);
    expect(bmp.readInt32LE(22)).toBe(984);
    expect(bmp.readUInt16LE(26)).toBe(1);
    expect(bmp.readUInt16LE(28)).toBe(1);
    expect(bmp.readUInt32LE(30)).toBe(0);
    expect(bmp.readInt32LE(38)).toBe(8000);
    expect(bmp.readInt32LE(42)).toBe(8000);
    expect(bmp.length).toBe(62 + 100 * 984);
  });

  it('색표는 0 흰색, 1 검정이다', () => {
    const bmp = encodeBmp(createBitmap(8, 1));
    expect([...bmp.subarray(54, 62)]).toEqual([255, 255, 255, 0, 0, 0, 0, 0]);
  });

  it('아래 행부터 4바이트 경계로 적고 남는 비트는 0 이다', () => {
    const bitmap = createBitmap(10, 2);
    setBit(bitmap, 0, 0);
    setBit(bitmap, 9, 1);
    const bmp = encodeBmp(bitmap);
    expect(bmp.length).toBe(62 + 4 * 2);
    expect([...bmp.subarray(62)]).toEqual([0x00, 0x40, 0, 0, 0x80, 0x00, 0, 0]);
  });
});
