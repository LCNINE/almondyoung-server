import { isInteriorSiteUrl } from './interior-site-url';

const BUCKET = 'acme-public';
const ID = '019e0000-0000-7000-8000-00000000a001';

describe('isInteriorSiteUrl', () => {
  it.each([
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html`,
    `http://localhost:3005/files/local/acme-public/interior/sites/${ID}/index.html`,
    `http://localhost:3005/files/local/interior/sites/${ID}/index.html`,
    `http://127.0.0.1:3005/interior/sites/${ID}/index.html`,
  ])('우리 저장소 주소 %s 는 받는다', (url) => {
    expect(isInteriorSiteUrl(url, BUCKET)).toBe(true);
  });

  it.each([
    `https://other-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html`,
    `http://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html`,
    `https://evil.com/interior/sites/${ID}/index.html`,
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/tour.js`,
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html?x=1`,
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html#a`,
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html?`,
    `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/${ID}/index.html#`,
    '',
    'not a url',
  ])('그 밖의 주소 %s 는 거절한다', (url) => {
    expect(isInteriorSiteUrl(url, BUCKET)).toBe(false);
  });
});
