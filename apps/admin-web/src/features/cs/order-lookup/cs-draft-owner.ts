const OWNER_KEY = 'cs-intake-owner';
const PREFIXES = ['cs-intake:', 'cs-contact:'];
// 로그아웃한 페이지는 곧 떠난다. 그 사이의 재렌더·늦은 응답이 글을 되살리지 못하게 다음 페이지까지 막는다.
let leavingAfterSignout = false;

function clearDraftKeys(storage: Storage): void {
  for (let index = storage.length - 1; index >= 0; index -= 1) {
    const key = storage.key(index);
    if (key && PREFIXES.some((prefix) => key.startsWith(prefix))) {
      storage.removeItem(key);
    }
  }
}

export function ownCsDraftStorage(userId: string): Storage | null {
  if (leavingAfterSignout) return null;
  try {
    const storage = window.sessionStorage;
    const owner = storage.getItem(OWNER_KEY);

    if (owner && owner !== userId) {
      clearDraftKeys(storage);
    }

    storage.setItem(OWNER_KEY, userId);
    return storage;
  } catch {
    return null;
  }
}

export function markCsDraftSignedOut(userId: string): void {
  try {
    const storage = window.sessionStorage;
    if (storage.getItem(OWNER_KEY) !== userId) return;
    clearDraftKeys(storage);
    storage.setItem(OWNER_KEY, '__signed-out__');
  } catch {
    // 화면의 메모리 초안은 별도로 비운다.
  }
}

/** 로그아웃에 성공하고 주소를 옮기기 직전에 부른다. */
export function discardCsDraftsOnSignout(): void {
  leavingAfterSignout = true;
  try {
    const storage = window.sessionStorage;
    clearDraftKeys(storage);
    storage.removeItem(OWNER_KEY);
  } catch {
    // 저장소가 막혀 있어도 로그아웃은 끝나야 한다.
  }
}

/** 세션이 이미 끝났다. 이때 이동을 막으면 끝난 화면과 적던 글이 그대로 남는다. */
export function isLeavingAfterSignout(): boolean {
  return leavingAfterSignout;
}

export function writableCsDraftStorage(userId: string): Storage | null {
  if (leavingAfterSignout) return null;
  try {
    const storage = window.sessionStorage;
    const owner = storage.getItem(OWNER_KEY);
    if (owner && owner !== userId) return null;
    if (!owner) storage.setItem(OWNER_KEY, userId);
    return storage;
  } catch {
    return null;
  }
}

export function hasDifferentCsDraftOwner(userId: string): boolean {
  try {
    const owner = window.sessionStorage.getItem(OWNER_KEY);
    return owner !== null && owner !== userId;
  } catch {
    return false;
  }
}
