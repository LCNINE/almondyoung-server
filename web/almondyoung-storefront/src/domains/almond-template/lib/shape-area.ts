import ClipperLib, { type Path, type Paths } from "clipper-lib"
import { FRAME_PATHS } from "./art-library"
import { DRAW_ART } from "./draw-art"
import type { Layer } from "./document"
import {
  lineDashArray,
  lineGeometry,
  lineWidth,
  type Point,
} from "./line-shape"
import {
  shapeOutline,
  splitContours,
  toAbsolute,
  type PathPoint,
} from "./path-shape"
import { strokeStyle } from "../components/graphic"

const CURVE_STEPS = 16
const CIRCLE_STEPS = 32
const FLATTEN_MM = 0.005
// 점선 조각이 이보다 많으면 합치는 동안 화면이 멈춘다
const MAX_PIECES = 4000
// SVG 기본 miterlimit
const MITER_LIMIT = 4
const EPSILON = 1e-6

export type Area = Point[][]

type Polyline = { points: Point[]; closed: boolean }

type Pen = {
  width: number
  cap: "butt" | "round" | "square"
  join: "miter" | "round"
  dash?: number[]
}

const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

const cubicAt = (a: Point, c1: Point, c2: Point, b: Point, t: number) => {
  const u = 1 - t

  return {
    x:
      u * u * u * a.x +
      3 * u * u * t * c1.x +
      3 * u * t * t * c2.x +
      t * t * t * b.x,
    y:
      u * u * u * a.y +
      3 * u * u * t * c1.y +
      3 * u * t * t * c2.y +
      t * t * t * b.y,
  }
}

function flattenContour(points: PathPoint[], closed: boolean): Point[] {
  const out: Point[] = []

  points.forEach((a, i) => {
    const b = points[i + 1] ?? (closed ? points[0] : undefined)

    out.push({ x: a.x, y: a.y })

    if (!b || (a.ox === undefined && b.ix === undefined)) {
      return
    }

    const c1 = { x: a.ox ?? a.x, y: a.oy ?? a.y }
    const c2 = { x: b.ix ?? b.x, y: b.iy ?? b.y }

    for (let step = 1; step < CURVE_STEPS; step++) {
      out.push(cubicAt(a, c1, c2, b, step / CURVE_STEPS))
    }
  })

  return out
}

// 편집기가 쓰는 SVG 패스(절대 좌표 M L H V C Q A Z, 원호는 축이 기울지 않은 것)만 읽는다
export function flattenPath(d: string): Polyline[] {
  const lines: Polyline[] = []
  let current: Polyline = { points: [], closed: false }
  let at: Point = { x: 0, y: 0 }

  const go = (p: Point) => {
    current.points.push(p)
    at = p
  }

  for (const [, command, rest] of Array.from(
    d.matchAll(/([MLHVCQAZz])([^MLHVCQAZz]*)/g)
  )) {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number)
    const size = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7 }[
      command as "M" | "L" | "H" | "V" | "C" | "Q" | "A"
    ]

    if (!size) {
      current.closed = true
      at = current.points[0] ?? at
      continue
    }

    for (let i = 0; i + size <= n.length; i += size) {
      const v = n.slice(i, i + size)

      if (command === "M" && i === 0) {
        current = { points: [], closed: false }
        lines.push(current)
        go({ x: v[0], y: v[1] })
      } else if (command === "M" || command === "L") {
        go({ x: v[0], y: v[1] })
      } else if (command === "H") {
        go({ x: v[0], y: at.y })
      } else if (command === "V") {
        go({ x: at.x, y: v[0] })
      } else if (command === "A") {
        arcPoints(at, v).forEach(go)
      } else {
        const a = at
        const end = { x: v[size - 2], y: v[size - 1] }
        const q = { x: v[0], y: v[1] }
        const third = (from: Point) => ({
          x: from.x + ((q.x - from.x) * 2) / 3,
          y: from.y + ((q.y - from.y) * 2) / 3,
        })
        const c1 = command === "C" ? q : third(a)
        const c2 = command === "C" ? { x: v[2], y: v[3] } : third(end)

        for (let step = 1; step <= CURVE_STEPS; step++) {
          go(cubicAt(a, c1, c2, end, step / CURVE_STEPS))
        }
      }
    }
  }

  return lines
}

function arcPoints(from: Point, v: number[]): Point[] {
  const [rx0, ry0, , large, sweep, x, y] = v
  const ratio = rx0 / ry0
  const to = { x, y: y * ratio }
  const start = { x: from.x, y: from.y * ratio }
  const half = gap(start, to) / 2

  if (!half) {
    return []
  }

  const r = Math.max(rx0, half)
  const side = large === sweep ? -1 : 1
  const rise = (side * Math.sqrt(Math.max(0, r * r - half * half))) / half / 2
  const cx = (start.x + to.x) / 2 - (to.y - start.y) * rise
  const cy = (start.y + to.y) / 2 + (to.x - start.x) * rise
  const a0 = Math.atan2(start.y - cy, start.x - cx)
  let turn = Math.atan2(to.y - cy, to.x - cx) - a0

  if (sweep && turn < 0) turn += Math.PI * 2
  if (!sweep && turn > 0) turn -= Math.PI * 2

  const steps = Math.max(
    2,
    Math.ceil((Math.abs(turn) / (Math.PI * 2)) * CIRCLE_STEPS * 2)
  )

  return Array.from({ length: steps }, (_, i) => {
    const angle = a0 + (turn * (i + 1)) / steps

    return {
      x: cx + r * Math.cos(angle),
      y: (cy + r * Math.sin(angle)) / ratio,
    }
  })
}

function withoutRepeats({ points, closed }: Polyline): Polyline {
  const kept = points.filter(
    (p, i) => i === 0 || gap(p, points[i - 1]) > EPSILON
  )

  while (
    closed &&
    kept.length > 1 &&
    gap(kept[0], kept[kept.length - 1]) <= EPSILON
  ) {
    kept.pop()
  }

  return { points: kept, closed }
}

function dashed(line: Polyline, pattern: number[]): Polyline[] {
  const total = pattern.reduce((sum, value) => sum + value, 0)
  const path = line.closed ? [...line.points, line.points[0]] : line.points
  const length = path.reduce(
    (sum, p, i) => (i ? sum + gap(p, path[i - 1]) : 0),
    0
  )

  if (total <= EPSILON) {
    return [line]
  }

  if ((length / total) * 2 > MAX_PIECES) {
    throw new Error("점선 조각이 너무 많습니다")
  }

  const pieces: Polyline[] = []
  let index = 0
  let left = pattern[0]
  let current: Point[] | null = [path[0]]

  const flip = (at: Point) => {
    if (current) {
      pieces.push({ points: current, closed: false })
      current = null
    } else {
      current = [at]
    }

    index = (index + 1) % pattern.length
    left = pattern[index]
  }

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const span = gap(a, b)
    const dir = { x: (b.x - a.x) / span, y: (b.y - a.y) / span }
    let done = 0

    while (span - done > left) {
      done += left

      const at = { x: a.x + dir.x * done, y: a.y + dir.y * done }

      // 길이 0 인 점도 네모 끝이 선 방향을 따라가게 아주 짧은 선으로 남긴다
      if (current && left <= EPSILON) {
        current = [at, { x: at.x + dir.x * 1e-4, y: at.y + dir.y * 1e-4 }]
      } else {
        current?.push(at)
      }

      flip(at)
    }

    left -= span - done
    current?.push(b)
  }

  if (current && current.length > 1) {
    pieces.push({ points: current, closed: false })
  }

  return pieces
}

// 정수 격자에 올려 계산한다. 1칸이 0.0001mm
const SCALE = 1e4
const MIN_AREA_MM2 = 1e-3

const toGrid = (points: Point[]): Path =>
  points.map((p) => ({
    X: Math.round(p.x * SCALE),
    Y: Math.round(p.y * SCALE),
  }))

const fromGrid = (path: Path): Point[] =>
  path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }))

// SVG 와 같은 nonzero 규칙으로 칠해지는 면을 겹침 없는 윤곽들로 정리한다
export function uniteAreas(...areas: Area[]): Area {
  const clipper = new ClipperLib.Clipper()
  const solution: Paths = []
  const grid = areas.flat().map(toGrid)

  if (!grid.length) {
    return []
  }

  clipper.AddPaths(grid, ClipperLib.PolyType.ptSubject, true)
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    solution,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  )

  return solution
    .filter(
      (path) =>
        Math.abs(ClipperLib.Clipper.Area(path)) > MIN_AREA_MM2 * SCALE * SCALE
    )
    .map(fromGrid)
}

function strokeArea(lines: Polyline[], pen: Pen): Area {
  const { jtMiter, jtRound } = ClipperLib.JoinType
  const { etClosedLine, etOpenButt, etOpenRound, etOpenSquare } =
    ClipperLib.EndType

  if (pen.width <= 0) {
    return []
  }

  const offset = new ClipperLib.ClipperOffset(MITER_LIMIT, FLATTEN_MM * SCALE)
  const pieces = lines.flatMap((source) => {
    const line = withoutRepeats(source)

    return pen.dash ? dashed(line, pen.dash) : [line]
  })

  if (pieces.length > MAX_PIECES) {
    throw new Error("점선 조각이 너무 많습니다")
  }

  pieces.forEach(({ points, closed }) =>
    offset.AddPath(
      toGrid(points),
      pen.join === "round" ? jtRound : jtMiter,
      closed
        ? etClosedLine
        : { butt: etOpenButt, round: etOpenRound, square: etOpenSquare }[
            pen.cap
          ]
    )
  )

  const solution: Paths = []

  offset.Execute(solution, (pen.width / 2) * SCALE)

  return solution.map(fromGrid)
}

// 회전·반전까지 반영한 캔버스 좌표로 옮긴다
function worldPlacer(layer: Layer) {
  const cx = layer.x + layer.width / 2
  const cy = layer.y + layer.height / 2
  const rad = ((layer.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)

  return (p: Point): Point => {
    const dx = (p.x - cx) * (layer.flipX ? -1 : 1)
    const dy = (p.y - cy) * (layer.flipY ? -1 : 1)

    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }
  }
}

const numbers = (dash: string | undefined) =>
  dash ? dash.split(/[ ,]+/).map(Number) : undefined

const unfilled = (layer: Layer) => layer.fill === "none"

function contoursOf(layer: Layer): PathPoint[][] | null {
  if (layer.type === "path") {
    return splitContours(toAbsolute(layer.pathPoints ?? [], layer))
  }

  const outline = shapeOutline(layer)

  if (!outline) {
    return null
  }

  // SVG 원은 오른쪽 끝에서 시작한다. 시작점이 다르면 점선 자리가 어긋난다
  const ordered =
    layer.type === "ellipse" ? [...outline.slice(1), outline[0]] : outline

  return [toAbsolute(ordered, layer)]
}

// 면이 아니라 선으로만 보이는 레이어. 합치려면 선을 두께만큼의 면으로 바꿔야 한다
export function isInk(layer: Layer) {
  return (
    layer.type === "line" ||
    (layer.type === "path" && !layer.pathClosed) ||
    !!layer.brush ||
    unfilled(layer) ||
    isStrokeArt(layer)
  )
}

// 속이 빈 닫힌 도형. 이런 것끼리는 테두리 도형으로 합친다
export const isOutlineOnly = (layer: Layer) =>
  unfilled(layer) &&
  layer.type !== "line" &&
  !(layer.type === "path" && !layer.pathClosed) &&
  !layer.brush &&
  !isStrokeArt(layer)

export const isStrokeArt = (layer: Layer) =>
  DRAW_ART[layer.shapeVariant ?? ""]?.mode === "stroke"

export const inkColor = (layer: Layer) =>
  isStrokeArt(layer) ? layer.fill : (layer.stroke ?? layer.fill)

// 레이어가 화면에서 차지하는 면. 합칠 수 없는 레이어면 빈 배열
export function shapeArea(layer: Layer, asInk: boolean): Area {
  const place = worldPlacer(layer)

  return uniteAreas(localArea(layer, asInk).map((points) => points.map(place)))
}

function localArea(layer: Layer, asInk: boolean): Area {
  if (layer.type === "line") {
    return lineArea(layer)
  }

  const strokeWidth =
    layer.stroke && layer.stroke !== "none" ? (layer.strokeWidth ?? 0) : 0
  const penOf = (width: number): Pen => {
    const style = strokeStyle(layer, width)

    return {
      width,
      cap: style.strokeLinecap ?? "butt",
      join: style.strokeLinejoin ?? "miter",
      dash: numbers(style.strokeDasharray),
    }
  }

  const contours = contoursOf(layer)

  if (contours) {
    const closed = layer.type !== "path" || !!layer.pathClosed
    const lines = contours.map((contour) => ({
      points: flattenContour(contour, closed),
      closed: closed && contour.length > 2,
    }))

    return asInk
      ? strokeArea(lines, penOf(strokeWidth))
      : lines.map((line) => line.points)
  }

  const art = DRAW_ART[layer.shapeVariant ?? ""]
  const d = art?.d ?? FRAME_PATHS[layer.shapeVariant ?? ""]

  if (layer.type !== "rect" || !d) {
    return []
  }

  // 손그림·모양틀은 100×100 좌표에 그린 뒤 상자 크기로 늘린다. 선 두께도 같이 늘어난다
  const lines = flattenPath(d)
  let area = lines.map((line) => line.points)

  if (art?.mode === "stroke") {
    area = strokeArea(lines, {
      width: art.width ?? 6,
      cap: "round",
      join: "round",
      dash: numbers(art.dash),
    })
  } else if (asInk) {
    area = strokeArea(
      lines,
      penOf((strokeWidth * 100) / Math.max(layer.width, layer.height))
    )
  }

  return area.map((points) =>
    points.map((p) => ({
      x: layer.x + (p.x * layer.width) / 100,
      y: layer.y + (p.y * layer.height) / 100,
    }))
  )
}

function lineArea(layer: Layer): Area {
  const width = lineWidth(layer)
  const { d, caps } = lineGeometry(layer)
  const body = strokeArea(flattenPath(d), {
    width,
    cap: layer.strokeRound ? "round" : "square",
    join: layer.strokeRound ? "round" : "miter",
    dash: numbers(lineDashArray(layer)),
  })

  // 끝모양은 감는 방향이 제각각이라 하나씩 정리한 뒤 더한다
  const ends = caps.flatMap((cap) => {
    const lines = flattenPath(cap.d)

    return cap.filled
      ? uniteAreas(lines.map((line) => line.points))
      : strokeArea(lines, { width, cap: "butt", join: "miter" })
  })

  return [...body, ...ends]
}
