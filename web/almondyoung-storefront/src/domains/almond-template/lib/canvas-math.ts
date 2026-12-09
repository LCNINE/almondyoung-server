import type { Layer } from "./document"
import { MIN_LAYER_MM, mm } from "./layer"
import { photoBox } from "../components/graphic"

export type Box = { x0: number; y0: number; x1: number; y1: number }
export type Guides = { x: number[]; y: number[] }

export function layerBounds(layer: Layer): Box {
  const rad = ((layer.rotation ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const halfW = (layer.width * cos + layer.height * sin) / 2
  const halfH = (layer.width * sin + layer.height * cos) / 2
  const cx = layer.x + layer.width / 2
  const cy = layer.y + layer.height / 2
  return { x0: cx - halfW, y0: cy - halfH, x1: cx + halfW, y1: cy + halfH }
}

export function unionBounds(layers: Layer[]): Box {
  const boxes = layers.map(layerBounds)
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  }
}

function nearest(lines: number[], targets: number[], threshold: number) {
  let best: { shift: number; at: number } | null = null
  for (const line of lines)
    for (const at of targets) {
      const shift = at - line
      if (
        Math.abs(shift) <= threshold &&
        (!best || Math.abs(shift) < Math.abs(best.shift))
      )
        best = { shift, at }
    }
  return best
}

// 옮기는 상자의 시작·가운데·끝이 종이나 다른 요소의 시작·가운데·끝에 threshold 안으로 들어오면 붙인다
export function snapBox(
  moving: Box,
  others: Box[],
  paper: { widthMm: number; heightMm: number },
  threshold: number
) {
  const xs = [0, paper.widthMm / 2, paper.widthMm]
  const ys = [0, paper.heightMm / 2, paper.heightMm]
  for (const b of others) {
    xs.push(b.x0, (b.x0 + b.x1) / 2, b.x1)
    ys.push(b.y0, (b.y0 + b.y1) / 2, b.y1)
  }
  const sx = nearest(
    [moving.x0, (moving.x0 + moving.x1) / 2, moving.x1],
    xs,
    threshold
  )
  const sy = nearest(
    [moving.y0, (moving.y0 + moving.y1) / 2, moving.y1],
    ys,
    threshold
  )
  const dx = sx?.shift ?? 0
  const dy = sy?.shift ?? 0
  const lines = (values: number[], value: number | undefined) =>
    value === undefined
      ? []
      : values.filter((v) => Math.abs(v - value) < 1e-6).slice(0, 1)
  const after = {
    x0: moving.x0 + dx,
    x1: moving.x1 + dx,
    y0: moving.y0 + dy,
    y1: moving.y1 + dy,
  }
  return {
    dx,
    dy,
    guides: {
      x: lines([after.x0, (after.x0 + after.x1) / 2, after.x1], sx?.at),
      y: lines([after.y0, (after.y0 + after.y1) / 2, after.y1], sy?.at),
    } as Guides,
  }
}

// 묶음 상자가 from 에서 to 로 바뀔 때 구성원 각각을 같은 비율로 옮기고 늘린다
export function scaleIntoBox(layer: Layer, from: Box, to: Box) {
  const sx = (to.x1 - to.x0) / Math.max(from.x1 - from.x0, 1e-6)
  const sy = (to.y1 - to.y0) / Math.max(from.y1 - from.y0, 1e-6)

  return {
    x: mm(to.x0 + (layer.x - from.x0) * sx),
    y: mm(to.y0 + (layer.y - from.y0) * sy),
    width: Math.max(MIN_LAYER_MM, mm(layer.width * sx)),
    height: Math.max(MIN_LAYER_MM, mm(layer.height * sy)),
  }
}

// 묶음 가운데를 중심으로 돌린다. 여럿을 돌리면 0.1mm 반올림으로 사이가 벌어져 0.01 단위로 남긴다
export function rotateLayer(
  layer: Layer,
  center: { x: number; y: number },
  degrees: number
) {
  const fine = (value: number) => Math.round(value * 100) / 100
  const rad = (degrees * Math.PI) / 180
  const dx = layer.x + layer.width / 2 - center.x
  const dy = layer.y + layer.height / 2 - center.y
  const angle = (layer.rotation ?? 0) + degrees

  return {
    x: fine(
      center.x + dx * Math.cos(rad) - dy * Math.sin(rad) - layer.width / 2
    ),
    y: fine(
      center.y + dx * Math.sin(rad) + dy * Math.cos(rad) - layer.height / 2
    ),
    rotation: fine(angle - Math.round(angle / 360) * 360),
  }
}

// 옛 SVG의 slice 내부에서 잘린 여백까지 offset에 반영해, 첫 수정 때 사진 위치를 보존한다.
export function photoEditOffsets(layer: Layer) {
  const before = photoBox(layer)
  const full = photoBox({ ...layer, imageOffsetMode: "cover" })
  const offset = (
    value: number,
    shift: number,
    extra: number,
    overflow: number
  ) =>
    layer.imageOffsetMode === "cover" || overflow <= 1e-6
      ? value
      : Math.max(0, Math.min(1, (shift + extra / 2) / overflow))

  return {
    imageOffsetMode: "cover" as const,
    imageOffsetX: offset(
      layer.imageOffsetX ?? 0.5,
      layer.x - before.x,
      full.width - before.width,
      full.width - layer.width
    ),
    imageOffsetY: offset(
      layer.imageOffsetY ?? 0.5,
      layer.y - before.y,
      full.height - before.height,
      full.height - layer.height
    ),
  }
}

export function panPhoto(layer: Layer, dx: number, dy: number): Partial<Layer> {
  const photo = photoBox(layer)
  const rad = ((layer.rotation ?? 0) * Math.PI) / 180
  const localDx =
    (dx * Math.cos(rad) + dy * Math.sin(rad)) * (layer.flipX ? -1 : 1)
  const localDy =
    (-dx * Math.sin(rad) + dy * Math.cos(rad)) * (layer.flipY ? -1 : 1)

  if (layer.crop) return panCrop(layer, localDx, localDy)

  const offset = (value: number, delta: number, overflow: number) =>
    overflow > 1e-6 ? Math.max(0, Math.min(1, value - delta / overflow)) : value

  return {
    imageOffsetX: offset(
      layer.imageOffsetX ?? 0.5,
      localDx,
      photo.width - layer.width
    ),
    imageOffsetY: offset(
      layer.imageOffsetY ?? 0.5,
      localDy,
      photo.height - layer.height
    ),
  }
}

export function scalePhoto(layer: Layer, imageScale: number): Partial<Layer> {
  if (!layer.crop) return { ...photoEditOffsets(layer), imageScale }

  const crop = layer.crop
  const ratio = Math.min(
    (layer.imageScale ?? 1) / imageScale,
    1 / Math.max(crop.w, crop.h)
  )
  const w = crop.w * ratio
  const h = crop.h * ratio

  return {
    imageOffsetMode: "cover",
    imageScale,
    crop: {
      x: Math.max(0, Math.min(1 - w, crop.x + (crop.w - w) / 2)),
      y: Math.max(0, Math.min(1 - h, crop.y + (crop.h - h) / 2)),
      w,
      h,
    },
  }
}

// 지금 보이는 사진 구간을 원본 대비 비율(crop)로 바꾼다. 예전 확대·위치 방식 사진을 자르기 시작할 때 쓴다
export function currentCrop(layer: Layer): NonNullable<Layer["crop"]> {
  if (layer.crop) return layer.crop
  const rect = photoBox(layer)
  const aspect =
    layer.pixelWidth && layer.pixelHeight
      ? layer.pixelWidth / layer.pixelHeight
      : rect.width / rect.height
  const drawnW =
    aspect > rect.width / rect.height ? rect.height * aspect : rect.width
  const drawnH =
    aspect > rect.width / rect.height ? rect.height : rect.width / aspect
  const drawnX = rect.x + (rect.width - drawnW) / 2
  const drawnY = rect.y + (rect.height - drawnH) / 2
  const clamp = (v: number) => Math.max(0, Math.min(1, v))
  const x = clamp((layer.x - drawnX) / drawnW)
  const y = clamp((layer.y - drawnY) / drawnH)
  return {
    x,
    y,
    w: Math.min(1 - x, layer.width / drawnW),
    h: Math.min(1 - y, layer.height / drawnH),
  }
}

// 자르기: 사진은 제자리에 두고 상자만 바꾼다. 상자는 사진 밖으로 나갈 수 없다
export function cropToBox(
  layer: Layer,
  box: { x: number; y: number; width: number; height: number }
): Partial<Layer> {
  const photo = photoBox({ ...layer, crop: currentCrop(layer) })
  // 사진 끝에서 0.1mm 반올림이 밖으로 넘지 않게 안쪽으로 맞춘다
  const left = Math.ceil(Math.max(box.x, photo.x) * 10 - 1e-6) / 10
  const top = Math.ceil(Math.max(box.y, photo.y) * 10 - 1e-6) / 10
  const right =
    Math.floor(Math.min(box.x + box.width, photo.x + photo.width) * 10 + 1e-6) /
    10
  const bottom =
    Math.floor(
      Math.min(box.y + box.height, photo.y + photo.height) * 10 + 1e-6
    ) / 10
  if (mm(right - left) < MIN_LAYER_MM || mm(bottom - top) < MIN_LAYER_MM) {
    return {}
  }

  return {
    x: left,
    y: top,
    width: mm(right - left),
    height: mm(bottom - top),
    crop: {
      x: (left - photo.x) / photo.width,
      y: (top - photo.y) / photo.height,
      w: (right - left) / photo.width,
      h: (bottom - top) / photo.height,
    },
  }
}

// 자르기 중 상자 안을 끌면 상자는 두고 사진을 민다
export function panCrop(layer: Layer, dx: number, dy: number): Partial<Layer> {
  const crop = currentCrop(layer)
  const photo = photoBox({ ...layer, crop })
  return {
    crop: {
      ...crop,
      x: Math.max(0, Math.min(1 - crop.w, crop.x - dx / photo.width)),
      y: Math.max(0, Math.min(1 - crop.h, crop.y - dy / photo.height)),
    },
  }
}

export type Gap = { x1: number; y1: number; x2: number; y2: number; mm: number }

function spans(a0: number, a1: number, b0: number, b1: number) {
  if (a1 <= b0) return [[a1, b0]]
  if (b1 <= a0) return [[b1, a0]]
  if (a0 >= b0 && a1 <= b1)
    return [
      [b0, a0],
      [a1, b1],
    ]
  if (b0 >= a0 && b1 <= a1)
    return [
      [a0, b0],
      [b1, a1],
    ]
  return []
}

// 고른 상자 a 와 가리킨 상자 b 사이 거리. 떨어져 있으면 그 사이, 한쪽이 안에 들면 네 변까지 잰다
export function gaps(a: Box, b: Box): Gap[] {
  const across = (a0: number, a1: number, b0: number, b1: number) =>
    a1 > b0 && b1 > a0
      ? (Math.max(a0, b0) + Math.min(a1, b1)) / 2
      : (a0 + a1) / 2
  const y = across(a.y0, a.y1, b.y0, b.y1)
  const x = across(a.x0, a.x1, b.x0, b.x1)
  const length = (from: number, to: number) => Math.round((to - from) * 10) / 10
  return [
    ...spans(a.x0, a.x1, b.x0, b.x1).map(([from, to]) => ({
      x1: from,
      y1: y,
      x2: to,
      y2: y,
      mm: length(from, to),
    })),
    ...spans(a.y0, a.y1, b.y0, b.y1).map(([from, to]) => ({
      x1: x,
      y1: from,
      x2: x,
      y2: to,
      mm: length(from, to),
    })),
  ].filter((gap) => gap.mm > 0)
}

export const FIT_MARGIN = { x: 180, y: 64 }
export const COMPACT_FIT_MARGIN = { x: 0, y: 16 }

export function fitScale(
  area: { width: number; height: number },
  paper: { widthMm: number; heightMm: number },
  margin: { x: number; y: number }
) {
  return Math.max(
    0.01,
    Math.min(
      (area.width - margin.x) / paper.widthMm,
      (area.height - margin.y) / paper.heightMm
    )
  )
}

export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 8

type Point = { x: number; y: number }

export function touchDistance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function touchMidpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export function pinchZoom(
  start: { zoom: number; distance: number },
  distance: number
) {
  return Math.max(
    MIN_ZOOM,
    Math.min(MAX_ZOOM, (start.zoom * distance) / start.distance)
  )
}

// 디자인의 (u, v) 비율 지점이 화면의 at 에 오도록 하는 스크롤 위치
export function anchoredScroll(
  anchor: { u: number; v: number },
  at: Point,
  size: { width: number; height: number },
  pad: Point
) {
  return {
    left: pad.x + anchor.u * size.width - at.x,
    top: pad.y + anchor.v * size.height - at.y,
  }
}

// 손잡이 투명 원 반경(화면 px). 폰에서는 손가락이 닿게 키우되 작은 요소에서는 서로 겹치지 않게 줄인다
export function handleHitRadius(
  compact: boolean,
  boxPx: { width: number; height: number }
) {
  if (!compact) return 12

  return Math.max(12, Math.min(22, Math.min(boxPx.width, boxPx.height) / 3))
}
