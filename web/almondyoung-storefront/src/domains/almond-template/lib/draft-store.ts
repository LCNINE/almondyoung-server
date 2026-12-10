import type { Design } from "./document"

export type Draft = { design: Design; savedAt: number }

const DB_NAME = "almond-template"
const STORE_NAME = "drafts"

let opening: Promise<IDBDatabase> | null = null

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function openDb(): Promise<IDBDatabase> {
  if (opening) return opening

  const request = indexedDB.open(DB_NAME, 1)

  request.onupgradeneeded = () => {
    request.result.createObjectStore(STORE_NAME)
  }

  opening = wrap(request)
  // 열기가 실패하면 다음 호출에서 다시 시도한다
  opening.catch(() => {
    opening = null
  })

  return opening
}

async function store(mode: IDBTransactionMode) {
  const db = await openDb()

  return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME)
}

// 요청 성공이 아니라 트랜잭션이 커밋돼야 쓰기가 끝난 것이다
async function commit(run: (objectStore: IDBObjectStore) => void) {
  const objectStore = await store("readwrite")
  const done = new Promise<void>((resolve, reject) => {
    objectStore.transaction.oncomplete = () => resolve()
    objectStore.transaction.onerror = () =>
      reject(objectStore.transaction.error)
    objectStore.transaction.onabort = () =>
      reject(objectStore.transaction.error)
  })

  run(objectStore)

  await done
}

export async function readDraft(key: string): Promise<Draft | null> {
  if (typeof indexedDB === "undefined") return null

  try {
    const value = await wrap((await store("readonly")).get(key))

    return (value as Draft | undefined) ?? null
  } catch {
    return null
  }
}

// 실제로 기록됐는지를 돌려준다. 같은 탭 로그인처럼 이 기록에 기대 떠나는 쪽이 확인한다
export async function writeDraft(
  key: string,
  design: Design
): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false

  try {
    const draft: Draft = { design, savedAt: Date.now() }

    await commit((objectStore) => objectStore.put(draft, key))

    return true
  } catch {
    // 임시본은 있으면 좋은 것이라 실패해도 편집을 막지 않는다
    return false
  }
}

export async function clearDraft(key: string): Promise<void> {
  if (typeof indexedDB === "undefined") return

  try {
    await commit((objectStore) => objectStore.delete(key))
  } catch {
    // 지우기 실패도 조용히 넘긴다
  }
}

export function draftAction(
  draft: Draft | null,
  resume: boolean
): "none" | "ask" | "restore" {
  if (!draft) return "none"
  if (resume) return "restore"

  return "ask"
}
