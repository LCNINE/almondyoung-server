import { sanitizeInternalRedirect } from './internal-redirect';

describe('sanitizeInternalRedirect', () => {
  it.each([
    ['/products/new?step=2', '/products/new?step=2'],
    ['/', '/'],
  ])('내부 경로 %s 는 그대로 둔다', (input, expected) => {
    expect(sanitizeInternalRedirect(input)).toBe(expected);
  });

  it.each([
    null,
    '',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example/path',
    '/\t/evil.example/path',
  ])('바깥으로 나가는 %p 는 / 로 바꾼다', (input) => {
    expect(sanitizeInternalRedirect(input)).toBe('/');
  });
});
