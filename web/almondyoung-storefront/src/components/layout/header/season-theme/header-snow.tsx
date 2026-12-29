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
    const remaining = new Date(endsAt).getTime() - Date.now()

    if (!canvas || !header || remaining <= 0) return
    if (isKnownSlowDevice() || isLowEndDevice()) return

    let snow: SnowHandle | null = null
    let loading = false
    let onScreen = false
    let disposed = false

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
      const { startSnow } = await import("@packages/season-snow")

      if (disposed) return

      snow = startSnow(canvas, layout(), {
        intensity,
        capsUrl: snowCaps.src,
        progress: loadSnowProgress(themeId),
        onSlowDevice: rememberSlowDevice,
      })
      update()
    }

    const update = () => {
      const active = onScreen && !document.hidden

      if (!active) {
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

    const intersection = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting
      update()
    })
    const resize = new ResizeObserver(() => {
      if (header.offsetWidth > 0) snow?.setScene(layout())
    })

    const cancelIdle = whenIdle(() => {
      intersection.observe(header)
      resize.observe(header)
    })

    const endTimer = setTimeout(
      () => {
        snow?.stop()
        disposed = true
      },
      Math.min(remaining, MAX_TIMEOUT_MS)
    )

    document.addEventListener("visibilitychange", update)
    window.addEventListener("pagehide", save)

    return () => {
      save()
      disposed = true
      cancelIdle()
      clearTimeout(endTimer)
      intersection.disconnect()
      resize.disconnect()
      document.removeEventListener("visibilitychange", update)
      window.removeEventListener("pagehide", save)
      snow?.stop()
    }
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
