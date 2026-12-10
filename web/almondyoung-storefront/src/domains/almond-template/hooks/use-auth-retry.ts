import { unstable_isUnrecognizedActionError } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { createBrowserLogger } from "@packages/web-observability/browser"
import { afterOfFailure } from "../lib/edit-link"
import type { EditorMode } from "./use-template-storage"

export const AUTH_CHANNEL = "almond-template-auth"

let restoring: Promise<boolean> | undefined

function restoreToken() {
  restoring ??= fetch("/api/auth/restore-token", {
    method: "POST",
    credentials: "include",
  })
    .then((response) => response.ok)
    .catch(() => false)
    .finally(() => {
      restoring = undefined
    })
  return restoring
}

const REFRESH_BEFORE_SECONDS = 5 * 60
const CHECK_INTERVAL_MS = 4 * 60 * 1000

// 편집기는 한 페이지에 오래 머물러 미들웨어 갱신이 안 일어나므로, 만료 5분 전이면 미리 갱신한다.
// restore-token 은 호출마다 refresh 토큰을 회전시키므로 만료가 가까울 때만 부른다.
async function refreshIfExpiring() {
  try {
    const response = await fetch("/api/auth/session", { cache: "no-store" })
    const { expiresIn, refreshable } = (await response.json()) as {
      expiresIn: number | null
      refreshable: boolean
    }
    if (
      refreshable &&
      (expiresIn === null || expiresIn < REFRESH_BEFORE_SECONDS)
    )
      await restoreToken()
  } catch {
    return
  }
}

export function isUnauthorized(error: unknown) {
  const err = error as { digest?: string; message?: string } | undefined
  return err?.digest === "UNAUTHORIZED" || err?.message === "UNAUTHORIZED"
}

// 배포 전에 연 탭은 서버 액션 id 가 달라 저장·업로드가 전부 실패한다
// 고객 편집기는 임시본이 남아 새로고침해도 이어서 할 수 있고, 디자이너 편집기는 임시본이 없다
export function failureMessage(
  error: unknown,
  failure: string,
  mode: EditorMode,
  updatedReload: string
) {
  if (unstable_isUnrecognizedActionError(error))
    return mode === "designer"
      ? "사이트가 업데이트되어 이 화면에서는 처리할 수 없습니다. 새로고침 후 다시 시도해 주세요. 저장하지 않은 작업은 사라집니다."
      : updatedReload

  return failure
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// 네트워크가 잠깐 끊기거나 서버가 순간 응답하지 못한 실패는 다시 보내면 대개 성공한다.
// 로그인 만료·배포 전 탭은 다시 보내도 같으므로 바로 넘긴다
export async function retryTransient<T>(run: () => Promise<T>, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (
        attempt >= attempts ||
        isUnauthorized(error) ||
        unstable_isUnrecognizedActionError(error)
      )
        throw error
      await wait(600 * attempt)
    }
  }
}

type Task = () => Promise<void>

const logger = createBrowserLogger({ component: "almond-template.editor" })
const failureContext = new WeakMap<object, Record<string, unknown>>()

// 화면에는 묶음 문구만 보이므로, 어느 단계에서 무엇이 실패했는지는 로그로만 남는다
export function withFailureContext(
  error: unknown,
  context: Record<string, unknown>
) {
  if (error && typeof error === "object" && !failureContext.has(error))
    failureContext.set(error, context)
  return error
}

export function failureStageOf(error: unknown) {
  const stage =
    error && typeof error === "object"
      ? failureContext.get(error)?.stage
      : undefined
  return typeof stage === "string" ? stage : undefined
}

export function reportThumbnailFallback(error: unknown) {
  logger.warn("almond_template.thumbnail_fallback", { error })
}

export function reportFailure(error: unknown, failure: string) {
  logger.error("almond_template.task_failed", {
    error,
    attributes: {
      failure,
      ...(error && typeof error === "object"
        ? failureContext.get(error)
        : undefined),
    },
  })
}

export function useAuthRetry(
  setMessage: (
    message: string,
    options?: { retry?: () => void; sticky?: boolean }
  ) => void,
  mode: EditorMode
) {
  const t = useTranslations("almondEditor")
  const [authRequired, setAuthRequired] = useState(false)
  const pending = useRef<{ task: Task; failure: string } | null>(null)
  const [pendingFailure, setPendingFailure] = useState<string | null>(null)

  const attempt = async (task: Task) => {
    try {
      await task()
      return true
    } catch (error) {
      if (!isUnauthorized(error)) throw error
    }
    if (await restoreToken()) {
      try {
        await task()
        return true
      } catch (error) {
        if (!isUnauthorized(error)) throw error
      }
    }
    return false
  }

  // 배포 뒤 탭은 다시 해도 같으므로 다시 시도 없이 남기기만 한다
  const notifyFailure = (error: unknown, task: Task, failure: string) => {
    const message = failureMessage(error, failure, mode, t("updatedReload"))

    if (unstable_isUnrecognizedActionError(error))
      return setMessage(message, { sticky: true })

    setMessage(message, { retry: () => void runAuthed(task, failure) })
  }

  const runAuthed = async (task: Task, failure: string): Promise<void> => {
    try {
      if (await attempt(task)) return
      pending.current = { task, failure }
      setPendingFailure(failure)
      setAuthRequired(true)
    } catch (error) {
      reportFailure(error, failure)
      notifyFailure(error, task, failure)
    }
  }

  const retryPending = async () => {
    const current = pending.current
    if (!current) return
    try {
      if (await attempt(current.task)) {
        pending.current = null
        setPendingFailure(null)
        setAuthRequired(false)
      }
    } catch (error) {
      pending.current = null
      setPendingFailure(null)
      setAuthRequired(false)
      reportFailure(error, current.failure)
      notifyFailure(error, current.task, current.failure)
    }
  }

  useEffect(() => {
    if (!authRequired) return
    const onFocus = () => void retryPending()
    const channel = new BroadcastChannel(AUTH_CHANNEL)
    channel.onmessage = onFocus
    window.addEventListener("focus", onFocus)
    return () => {
      channel.close()
      window.removeEventListener("focus", onFocus)
    }
  }, [authRequired])

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") void refreshIfExpiring()
    }
    check()
    const timer = setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener("visibilitychange", check)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [])

  const dismissAuth = () => {
    const failure = pending.current?.failure ?? null

    pending.current = null
    setPendingFailure(null)
    setAuthRequired(false)
    const after = afterOfFailure(failure)

    // 닫으면 하려던 저장·주문이 안 된 채라는 걸 남겨 둔다
    if (after === "order")
      setMessage(t("auth.dismissedOrder"), { sticky: true })
    else if (after === "save" || after === "saveAs")
      setMessage(t("auth.dismissed"), { sticky: true })
  }

  return {
    authRequired,
    pendingFailure,
    runAuthed,
    retryPending,
    dismissAuth,
  }
}
