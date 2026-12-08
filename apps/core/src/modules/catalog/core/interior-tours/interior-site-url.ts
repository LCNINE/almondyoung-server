const SITE_PATH = /^(?:\/files\/local(?:\/[^/]+)?)?\/interior\/sites\/[0-9a-f-]{36}\/index\.html$/i;
const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

export function isInteriorSiteUrl(value: string, publicBucket: string): boolean {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (
    value.includes('?') ||
    value.includes('#') ||
    url.search !== '' ||
    url.hash !== '' ||
    !SITE_PATH.test(url.pathname)
  ) {
    return false;
  }

  const isOurBucket = url.protocol === 'https:' && url.host === `${publicBucket}.s3.ap-northeast-2.amazonaws.com`;
  const isLocalStorage = url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname);

  return isOurBucket || isLocalStorage;
}
