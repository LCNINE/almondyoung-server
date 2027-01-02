"use client"

import { useEffect, useRef, useState } from "react"

type LatLng = { lat: number; lng: number }
export type Bbox = [number, number, number, number]
export type MapControls = {
  zoom: (delta: number) => void
  bounds: () => Bbox
  recenter: () => void
}
type KakaoLatLng = { getLat(): number; getLng(): number }
type KakaoMapInstance = {
  getBounds(): { getSouthWest(): KakaoLatLng; getNorthEast(): KakaoLatLng }
  getLevel(): number
  setLevel(level: number): void
  setCenter(center: KakaoLatLng): void
}
type KakaoLayer = { setMap(map: KakaoMapInstance | null): void }
type KakaoMaps = {
  load(callback: () => void): void
  LatLng: new (lat: number, lng: number) => KakaoLatLng
  Map: new (
    container: HTMLElement,
    options: {
      center: KakaoLatLng
      level: number
      draggable: boolean
      scrollwheel: boolean
      disableDoubleClickZoom: boolean
    }
  ) => KakaoMapInstance
  CustomOverlay: new (options: {
    position: KakaoLatLng
    content: HTMLElement
    yAnchor?: number
    zIndex?: number
    clickable?: boolean
  }) => KakaoLayer
  Circle: new (options: {
    center: KakaoLatLng
    radius: number
    strokeWeight: number
    fillColor: string
    fillOpacity: number
  }) => KakaoLayer
}

declare global {
  interface Window {
    kakao?: { maps: KakaoMaps }
  }
}

const KEY = process.env.NEXT_PUBLIC_KAKAO_MAP_JS_KEY
const LOAD_TIMEOUT_MS = 8000

let sdk: Promise<KakaoMaps> | null = null

function loadKakao(): Promise<KakaoMaps> {
  if (sdk) return sdk

  sdk = new Promise<KakaoMaps>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("kakao timeout")),
      LOAD_TIMEOUT_MS
    )
    const ready = () =>
      window.kakao?.maps.load(() => {
        window.clearTimeout(timer)
        if (window.kakao) resolve(window.kakao.maps)
      })
    if (window.kakao?.maps) {
      ready()

      return
    }

    const script = document.createElement("script")
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KEY}&autoload=false`
    script.async = true
    script.onload = ready
    script.onerror = () => {
      window.clearTimeout(timer)
      reject(new Error("kakao script"))
    }
    document.head.append(script)
  }).catch((error: unknown) => {
    sdk = null
    throw error
  })

  return sdk
}

function dot(color: string, size: number) {
  const el = document.createElement("span")
  el.style.cssText = `display:block;width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.25)`

  return el
}

function pinButton(
  id: number,
  label: string,
  picked: boolean,
  onClick: () => void
) {
  const button = document.createElement("button")
  button.type = "button"
  button.dataset.pin = String(id)
  button.setAttribute("aria-label", label)
  button.setAttribute("aria-pressed", String(picked))
  button.style.cssText =
    "display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:0;background:transparent;cursor:pointer"
  const mark = dot("#1b64da", picked ? 18 : 12)
  if (picked) mark.style.boxShadow = "0 0 0 6px rgba(27,100,218,.25)"
  button.append(mark)
  button.addEventListener("click", onClick)

  return button
}

function ourLabel(text: string) {
  const wrap = document.createElement("span")
  wrap.style.cssText =
    "display:flex;flex-direction:column;align-items:center;gap:4px"
  const label = document.createElement("span")
  label.textContent = text
  label.style.cssText =
    "padding:4px 10px;border-radius:8px;background:#191f28;color:#fff;font-size:13px;line-height:20px;font-weight:700;white-space:nowrap"
  wrap.append(label, dot("#191f28", 14))

  return wrap
}

export type KakaoMapProps = {
  center: LatLng
  ourLabel: string
  label: string
  pins: { id: number; lat: number; lng: number }[]
  heat: { lat: number; lng: number; count: number }[]
  level?: number
  interactive?: boolean
  onUnavailable: () => void
  onReady?: (controls: MapControls) => void
  pinLabel?: string
  picked?: number | null
  onPick?: (id: number) => void
}

export function KakaoMap({
  center,
  ourLabel: ourText,
  label,
  pins,
  heat,
  level = 4,
  interactive = false,
  onUnavailable,
  onReady,
  pinLabel = "",
  picked = null,
  onPick,
}: KakaoMapProps) {
  const box = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<KakaoMapInstance | null>(null)
  const unavailable = useRef(onUnavailable)
  unavailable.current = onUnavailable
  const ready = useRef(onReady)
  ready.current = onReady
  const pick = useRef(onPick)
  pick.current = onPick
  const pickable = !!onPick
  const refocus = useRef<number | null>(null)

  useEffect(() => {
    if (!KEY) {
      unavailable.current()

      return
    }

    let alive = true
    loadKakao().then(
      (maps) => {
        if (!alive || !box.current) return

        const created = new maps.Map(box.current, {
          center: new maps.LatLng(center.lat, center.lng),
          level,
          draggable: interactive,
          scrollwheel: interactive,
          disableDoubleClickZoom: !interactive,
        })
        setMap(created)
        ready.current?.({
          zoom: (delta) => created.setLevel(created.getLevel() + delta),
          recenter: () => {
            created.setLevel(level)
            created.setCenter(new maps.LatLng(center.lat, center.lng))
          },
          bounds: () => {
            const b = created.getBounds()
            const sw = b.getSouthWest()
            const ne = b.getNorthEast()

            return [sw.getLng(), sw.getLat(), ne.getLng(), ne.getLat()]
          },
        })
      },
      () => {
        if (alive) unavailable.current()
      }
    )

    return () => {
      alive = false
    }
  }, [center.lat, center.lng, level, interactive])

  useEffect(() => {
    const maps = window.kakao?.maps
    if (!map || !maps) return

    const max = Math.max(1, ...heat.map((h) => h.count))
    const layers: KakaoLayer[] = [
      ...heat.map(
        (h) =>
          new maps.Circle({
            center: new maps.LatLng(h.lat, h.lng),
            radius: 60,
            strokeWeight: 0,
            fillColor: "#1b64da",
            fillOpacity: 0.12 + (h.count / max) * 0.45,
          })
      ),
      ...pins.map(
        (p) =>
          new maps.CustomOverlay({
            position: new maps.LatLng(p.lat, p.lng),
            content: pickable
              ? pinButton(p.id, pinLabel, p.id === picked, () => {
                  refocus.current = p.id
                  pick.current?.(p.id)
                })
              : dot("#1b64da", 12),
            zIndex: p.id === picked ? 3 : 1,
            clickable: pickable,
          })
      ),
      new maps.CustomOverlay({
        position: new maps.LatLng(center.lat, center.lng),
        content: ourLabel(ourText),
        yAnchor: 1,
        zIndex: 2,
      }),
    ]
    for (const layer of layers) layer.setMap(map)
    if (refocus.current !== null) {
      box.current
        ?.querySelector<HTMLButtonElement>(`[data-pin="${refocus.current}"]`)
        ?.focus({ preventScroll: true })
      refocus.current = null
    }

    return () => {
      for (const layer of layers) layer.setMap(null)
    }
  }, [
    map,
    pins,
    heat,
    center.lat,
    center.lng,
    ourText,
    pickable,
    pinLabel,
    picked,
  ])

  if (!KEY) return null

  return (
    <div
      ref={box}
      role={pickable ? "group" : "img"}
      aria-label={label}
      className="absolute inset-0"
    />
  )
}
