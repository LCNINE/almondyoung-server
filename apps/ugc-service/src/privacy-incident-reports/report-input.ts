export type ReportImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

const KOREAN_MOBILE = /^01[016789]\d{7,8}$/;

/**
 * 국내 휴대폰 번호를 숫자만(01012345678)으로 맞춘다. 휴대폰 번호가 아니면 null.
 * 번호별 묶음과 횟수 제한이 이 값으로 세므로, 표기가 달라도 한 값이 돼야 한다.
 */
export function normalizeKoreanMobile(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  const local = digits.startsWith('82') ? `0${digits.slice(2)}` : digits;
  return KOREAN_MOBILE.test(local) ? local : null;
}

const startsWith = (buffer: Buffer, bytes: readonly number[], offset = 0) =>
  buffer.length >= offset + bytes.length && bytes.every((byte, index) => buffer[offset + index] === byte);

/** 파일 머리 바이트로 이미지 종류를 본다. 보낸 쪽이 적은 이름·타입은 믿지 않는다. */
export function sniffImageMime(head: Buffer): ReportImageMime | null {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // RIFF....WEBP
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}
