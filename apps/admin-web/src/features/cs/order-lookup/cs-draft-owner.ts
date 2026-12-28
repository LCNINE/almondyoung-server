const OWNER_KEY = 'cs-intake-owner';
const PREFIXES = ['cs-intake:', 'cs-contact:'];

function clearDraftKeys(storage: Storage): void {
  for (let index = storage.length - 1; index >= 0; index -= 1) {
    const key = storage.key(index);
    if (key && PREFIXES.some((prefix) => key.startsWith(prefix))) {
      storage.removeItem(key);
    }
  }
}

export function ownCsDraftStorage(userId: string): Storage | null {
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

export function writableCsDraftStorage(userId: string): Storage | null {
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
