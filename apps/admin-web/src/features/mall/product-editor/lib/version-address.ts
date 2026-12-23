import { SENTINEL_KEY, chooseNavigation } from '@/lib/navigation-guard';

const PRODUCT_LIST = '/mall/products-list';

export function toVersionPath(
  masterId: string,
  versionId: string | null
): string {
  const path = `${PRODUCT_LIST}/${masterId}`;

  return versionId ? `${path}?versionId=${versionId}` : path;
}

export function isGuardedEntry(): boolean {
  return chooseNavigation(window.history.state) === 'replace';
}

export function showVersion(masterId: string, versionId: string | null) {
  window.history.replaceState(
    isGuardedEntry() ? { [SENTINEL_KEY]: true } : null,
    '',
    toVersionPath(masterId, versionId)
  );
}
