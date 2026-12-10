import { useEffect, useState } from "react"
import { AUTH_CHANNEL } from "./use-auth-retry"

// 팝업 로그인을 마치면 로그인 완료 창이 보내는 신호로 로그인 상태가 된다
export function useSignedIn(initial: boolean) {
  const [signedIn, setSignedIn] = useState(initial)

  useEffect(() => {
    if (signedIn || typeof BroadcastChannel === "undefined") return
    const channel = new BroadcastChannel(AUTH_CHANNEL)
    channel.onmessage = () => setSignedIn(true)

    return () => channel.close()
  }, [signedIn])

  return signedIn
}
