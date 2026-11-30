import { DOTS_PER_MM, type MonoBitmap } from './label-model';

const PIXEL_OFFSET = 62;

/** 1비트 BMP. 윈도우 GDI 가 머리말과 픽셀을 그대로 받는다. 해상도 칸으로 앱이 종이 크기를 안다. */
export function encodeBmp(bitmap: MonoBitmap): Buffer {
  const rowBytes = Math.ceil(bitmap.widthDots / 32) * 4;
  const pixelBytes = rowBytes * bitmap.heightDots;
  const out = Buffer.alloc(PIXEL_OFFSET + pixelBytes);

  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(PIXEL_OFFSET, 10);

  out.writeUInt32LE(40, 14);
  out.writeInt32LE(bitmap.widthDots, 18);
  out.writeInt32LE(bitmap.heightDots, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(1, 28);
  out.writeUInt32LE(pixelBytes, 34);
  out.writeInt32LE(DOTS_PER_MM * 1000, 38);
  out.writeInt32LE(DOTS_PER_MM * 1000, 42);
  out.writeUInt32LE(2, 46);
  out.writeUInt32LE(2, 50);

  // 0 = 흰색, 1 = 검정
  out.writeUInt32LE(0x00ffffff, 54);
  out.writeUInt32LE(0, 58);

  for (let y = 0; y < bitmap.heightDots; y++) {
    const row = bitmap.data.subarray(y * bitmap.bytesPerRow, (y + 1) * bitmap.bytesPerRow);
    out.set(row, PIXEL_OFFSET + (bitmap.heightDots - 1 - y) * rowBytes);
  }

  return out;
}
