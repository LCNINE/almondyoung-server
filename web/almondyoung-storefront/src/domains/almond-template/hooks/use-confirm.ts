import { useCallback, useEffect, useRef, useState } from "react"

export type Confirm = (message: string) => Promise<boolean>

export type ConfirmState = {
  message: string | null
  confirm: Confirm
  answer: (accepted: boolean) => void
}

// window.confirm 대신 화면 안의 확인창을 쓴다. 닫거나 취소하면 false 로 끝난다
export function useConfirmState(): ConfirmState {
  const [message, setMessage] = useState<string | null>(null)
  const settle = useRef<((accepted: boolean) => void) | null>(null)
  // 확인창을 연 채 사라져도 기다리는 쪽이 멈추지 않게 취소로 끝낸다
  useEffect(() => () => settle.current?.(false), [])
  const answer = useCallback((accepted: boolean) => {
    settle.current?.(accepted)
    settle.current = null
    setMessage(null)
  }, [])
  const confirm = useCallback<Confirm>((text) => {
    settle.current?.(false)

    return new Promise<boolean>((resolve) => {
      settle.current = resolve
      setMessage(text)
    })
  }, [])

  return { message, confirm, answer }
}
