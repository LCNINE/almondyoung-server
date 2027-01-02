import { SENTINEL_KEY, chooseNavigation } from '@/lib/navigation-guard';
import { buildDraftEditPath } from '../../my-drafts/lib/draft-edit-path';

export function toVersionPath(
  masterId: string,
  versionId: string | null
): string {
  return versionId
    ? buildDraftEditPath(masterId, versionId)
    : `/mall/products-list/${masterId}`;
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
