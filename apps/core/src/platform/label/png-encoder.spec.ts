import { crc32, inflateSync } from 'zlib';
import { createBitmap, setBit } from './label-model';
import { encodePng } from './png-encoder';

function chunks(png: Buffer): { type: string; body: Buffer; crcOk: boolean }[] {
  const out: { type: string; body: Buffer; crcOk: boolean }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    const crcOk = png.readUInt32BE(at + 8 + length) === crc32(png.subarray(at + 4, at + 8 + length)) >>> 0;
    out.push({ type, body, crcOk });
    at += 12 + length;
  }
  return out;
}

describe('encodePng', () => {
  it('PNG 서명 뒤에 IHDR·IDAT·IEND 를 CRC 와 함께 적고 1비트 회색으로 크기를 싣는다', () => {
    const png = encodePng(createBitmap(600, 360));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const list = chunks(png);
    expect(list.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(list.every((c) => c.crcOk)).toBe(true);
    const ihdr = list[0].body;
    expect(ihdr.readUInt32BE(0)).toBe(600);
    expect(ihdr.readUInt32BE(4)).toBe(360);
    expect([...ihdr.subarray(8)]).toEqual([1, 0, 0, 0, 0]);
  });

  it('행마다 필터 0 을 앞에 두고 검정(1)을 0 으로 뒤집어 적는다', () => {
    const bitmap = createBitmap(10, 2);
    setBit(bitmap, 0, 0);
    setBit(bitmap, 9, 1);
    const raw = inflateSync(chunks(encodePng(bitmap))[1].body);
    expect([...raw]).toEqual([0, 0b01111111, 0xff, 0, 0xff, 0b10111111]);
  });

  it('흰 라벨은 비트맵보다 훨씬 작다', () => {
    expect(encodePng(createBitmap(600, 360)).length).toBeLessThan(1000);
  });
});
