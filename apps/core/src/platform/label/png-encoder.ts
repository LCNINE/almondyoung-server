import { crc32, deflateSync } from 'zlib';
import type { MonoBitmap } from './label-model';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

/**
 * 1비트 흑백 PNG. 브라우저 인쇄용 — 픽셀이 프린터 dot 과 1:1 이도록 프린터 해상도로 그린 비트맵을 그대로 담는다.
 * PNG 의 1비트 회색은 0 = 검정이라 비트맵(1 = 검정)을 뒤집어 넣는다.
 */
export function encodePng(bitmap: MonoBitmap): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(bitmap.widthDots, 0);
  ihdr.writeUInt32BE(bitmap.heightDots, 4);
  ihdr[8] = 1; // 비트 깊이
  ihdr[9] = 0; // 회색
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // 필터 방식 0
  ihdr[12] = 0; // 인터레이스 없음

  const raw = Buffer.alloc((bitmap.bytesPerRow + 1) * bitmap.heightDots);
  for (let y = 0; y < bitmap.heightDots; y++) {
    const at = y * (bitmap.bytesPerRow + 1);
    raw[at] = 0; // 행 필터 없음
    for (let i = 0; i < bitmap.bytesPerRow; i++) raw[at + 1 + i] = ~bitmap.data[y * bitmap.bytesPerRow + i] & 0xff;
  }

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
