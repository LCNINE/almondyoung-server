import { useCallback, useEffect, useState } from "react"

export type ToastOptions = { retry?: () => void; sticky?: boolean }

type Toast = {
  text: string
  id: number
  retry?: () => void
  sticky: boolean
}

const TOAST_MS = 3000

// 실패로 표시했거나 다시 시도가 달린 안내는 닫을 때까지 남기고, 나머지는 3초 뒤에 거둔다
export function useToastState() {
  const [toast, setToast] = useState<Toast>({ text: "", id: 0, sticky: false })

  const setMessage = useCallback(
    (text: string, options?: ToastOptions) =>
      setToast((current) => ({
        text,
        id: current.id + 1,
        retry: options?.retry,
        sticky: Boolean(options?.sticky || options?.retry),
      })),
    []
  )

  const dismissMessage = useCallback(
    () => setToast((current) => ({ ...current, text: "", retry: undefined })),
    []
  )

  useEffect(() => {
    if (!toast.text || toast.sticky) return

    const id = toast.id
    // 그사이 새 안내로 바뀌었으면 옛 타이머는 새 안내를 건드리지 않는다
    const timer = setTimeout(
      () =>
        setToast((current) =>
          current.id === id
            ? { ...current, text: "", retry: undefined }
            : current
        ),
      TOAST_MS
    )

    return () => clearTimeout(timer)
  }, [toast.id])

  return { toast, setMessage, dismissMessage }
}
