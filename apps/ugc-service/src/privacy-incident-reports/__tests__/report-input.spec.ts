import { normalizeKoreanMobile, sniffImageMime } from '../report-input';

describe('normalizeKoreanMobile', () => {
  it.each(['010-1234-5678', '010 1234 5678', '01012345678', '+82 10-1234-5678', '821012345678', ' 010.1234.5678 '])(
    '%s 는 01012345678 로 맞춘다',
    (input) => {
      expect(normalizeKoreanMobile(input)).toBe('01012345678');
    },
  );

  it('옛 10자리 휴대폰 번호도 받는다', () => {
    expect(normalizeKoreanMobile('011-234-5678')).toBe('0112345678');
  });

  it.each(['02-123-4567', '0101234', '', 'abc', '010-1234-56789', '070-1234-5678'])(
    '%s 는 휴대폰 번호가 아니다',
    (input) => {
      expect(normalizeKoreanMobile(input)).toBeNull();
    },
  );
});

describe('sniffImageMime', () => {
  const withHead = (head: number[] | string) =>
    Buffer.concat([typeof head === 'string' ? Buffer.from(head, 'latin1') : Buffer.from(head), Buffer.alloc(32)]);

  it('JPEG·PNG·WebP 는 머리 바이트로 알아본다', () => {
    expect(sniffImageMime(withHead([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageMime(withHead([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffImageMime(withHead('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
  });

  it('HEIC·PDF·다른 RIFF·빈 버퍼는 받지 않는다', () => {
    expect(sniffImageMime(withHead('\x00\x00\x00\x18ftypheic'))).toBeNull();
    expect(sniffImageMime(withHead('%PDF-1.7'))).toBeNull();
    expect(sniffImageMime(withHead('RIFF\x10\x00\x00\x00WAVEfmt '))).toBeNull();
    expect(sniffImageMime(Buffer.alloc(0))).toBeNull();
  });
});
