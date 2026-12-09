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

export async function readDraft(key: string): Promise<Draft | null> {
  if (typeof indexedDB === "undefined") return null

  try {
    const value = await wrap((await store("readonly")).get(key))

    return (value as Draft | undefined) ?? null
  } catch {
    return null
  }
}

export async function writeDraft(key: string, design: Design): Promise<void> {
  if (typeof indexedDB === "undefined") return

  try {
    const draft: Draft = { design, savedAt: Date.now() }

    await wrap((await store("readwrite")).put(draft, key))
  } catch {
    // 임시본은 있으면 좋은 것이라 실패해도 편집을 막지 않는다
  }
}

export async function clearDraft(key: string): Promise<void> {
  if (typeof indexedDB === "undefined") return

  try {
    await wrap((await store("readwrite")).delete(key))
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
