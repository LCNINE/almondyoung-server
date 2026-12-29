"use client"

import { isLowEndDevice } from "@packages/season-snow/device"
import snowCaps from "@packages/season-snow/snow-caps.webp"
import type { SnowHandle, SnowIntensity } from "@packages/season-snow"
import { useEffect, useRef } from "react"
import { measureSnowScene, heightAbove } from "./snow-scene"
import {
  isKnownSlowDevice,
  loadSnowProgress,
  rememberSlowDevice,
  saveSnowProgress,
} from "./snow-storage"

type Props = {
  themeId: string
  intensity: SnowIntensity
  endsAt: string
}

// setTimeout 이 담을 수 있는 최대 시간(약 24.8일). 넘기면 바로 실행돼 버린다
const MAX_TIMEOUT_MS = 2 ** 31 - 1

const VISIBLE_RATIO = 0.01

const whenIdle = (callback: () => void): (() => void) => {
  if ("requestIdleCallback" in window) {
    const id = window.requestIdleCallback(callback, { timeout: 3000 })
    return () => window.cancelIdleCallback(id)
  }

  const id = setTimeout(callback, 1000)
  return () => clearTimeout(id)
}

export function HeaderSnow({ themeId, intensity, endsAt }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const header = canvas?.closest("header")
    const endTime = new Date(endsAt).getTime()

    if (!canvas || !header || Date.now() >= endTime) return
    if (isKnownSlowDevice() || isLowEndDevice()) return

    let snow: SnowHandle | null = null
    let loading = false
    let onScreen = false
    let disposed = false
    let endTimer: number | undefined

    const save = () => {
      if (snow) saveSnowProgress(themeId, snow.progress())
    }

    const layout = () => {
      const scene = measureSnowScene(header)
      canvas.style.top = `${-heightAbove(header)}px`
      canvas.style.width = `${scene.width}px`
      canvas.style.height = `${scene.height}px`

      return scene
    }

    const load = async () => {
      loading = true

      try {
        const { startSnow } = await import("@packages/season-snow")

        if (disposed || header.offsetWidth === 0) return

        snow = startSnow(canvas, layout(), {
          intensity,
          capsUrl: snowCaps.src,
          progress: loadSnowProgress(themeId),
          onSlowDevice: () => {
            rememberSlowDevice()
            dispose()
          },
        })
        update()
      } finally {
        loading = false
      }
    }

    const update = () => {
      if (disposed) return

      if (Date.now() >= endTime) {
        dispose()
        return
      }

      if (!onScreen || document.hidden) {
        snow?.pause()
        save()
        return
      }

      if (snow) {
        snow.resume()
        return
      }

      // 효과를 못 받아도 헤더는 그대로다
      if (!loading) load().catch(() => {})
    }

    // 위로 숨은 헤더는 화면 경계에 맞닿아 있어 isIntersecting 으로는 숨은 줄 모른다
    const intersection = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry.intersectionRatio >= VISIBLE_RATIO
        update()
      },
      { threshold: VISIBLE_RATIO }
    )
    const relayout = () => {
      if (header.offsetWidth > 0) snow?.setScene(layout())
    }
    const resize = new ResizeObserver(relayout)

    const cancelIdle = whenIdle(() => {
      intersection.observe(header)
      resize.observe(header)
      header
        .querySelectorAll("[data-snow-depth], [data-snow-logo]")
        .forEach((element) => resize.observe(element))
    })

    const waitForEnd = () => {
      const remaining = endTime - Date.now()

      if (remaining <= 0) {
        dispose()
        return
      }

      endTimer = window.setTimeout(
        waitForEnd,
        Math.min(remaining, MAX_TIMEOUT_MS)
      )
    }

    const dispose = () => {
      if (disposed) return

      save()
      disposed = true
      cancelIdle()
      clearTimeout(endTimer)
      intersection.disconnect()
      resize.disconnect()
      document.removeEventListener("visibilitychange", update)
      window.removeEventListener("pagehide", save)
      window.removeEventListener("resize", relayout)
      snow?.stop()
    }

    waitForEnd()
    document.addEventListener("visibilitychange", update)
    window.addEventListener("pagehide", save)
    // 배율이 다른 모니터로 옮기면 요소 크기는 그대로여도 다시 그려야 한다
    window.addEventListener("resize", relayout)

    return dispose
  }, [themeId, intensity, endsAt])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute left-0 z-10"
      width={0}
      height={0}
    />
  )
}
