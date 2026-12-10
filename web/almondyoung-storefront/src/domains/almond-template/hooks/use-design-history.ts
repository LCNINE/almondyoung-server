import { useRef, useState } from "react"
import type { Design } from "../lib/document"

export function useDesignHistory(initial: () => Design) {
  const [design, setDesign] = useState<Design>(initial)
  const [history, setHistory] = useState<Design[]>([])
  const [future, setFuture] = useState<Design[]>([])

  const gesture = useRef<"off" | "open" | "pushed">("off")

  const change = (next: Design) => {
    if (gesture.current !== "pushed")
      setHistory((items) => [...items.slice(-29), design])
    if (gesture.current === "open") gesture.current = "pushed"
    setFuture([])
    setDesign(next)
  }
  // 슬라이더를 한 번 끄는 동안 바뀐 값은 되돌리기 한 번에 묶는다
  const startGesture = () => {
    gesture.current = "open"
  }
  const endGesture = () => {
    gesture.current = "off"
  }
  const commit = (before: Design) => {
    setHistory((items) => [...items.slice(-29), before])
    setFuture([])
  }
  const undo = () => {
    const prev = history.at(-1)
    if (prev) {
      setHistory(history.slice(0, -1))
      setFuture([design, ...future])
      setDesign(prev)
    }
  }
  const redo = () => {
    const next = future[0]
    if (next) {
      setFuture(future.slice(1))
      setHistory([...history, design])
      setDesign(next)
    }
  }

  return {
    design,
    setDesign,
    history,
    future,
    change,
    commit,
    undo,
    redo,
    startGesture,
    endGesture,
  }
}
