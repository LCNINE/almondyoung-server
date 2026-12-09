import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react"
import {
  resizeLayerFromHandle,
  updateLayer,
  type Design,
  type Layer,
} from "../lib/document"
import { mm } from "../lib/layer"
import { lineFromPoints, lineWidth, lineWorldPoints } from "../lib/line-shape"
import { stretchText } from "../components/graphic"
import {
  cropToBox,
  layerBounds,
  panCrop,
  panPhoto,
  photoEditOffsets,
  rotateLayer,
  scaleIntoBox,
  snapBox,
  unionBounds,
  COMPACT_FIT_MARGIN,
  FIT_MARGIN,
  MAX_ZOOM,
  MIN_ZOOM,
  anchoredScroll,
  fitScale,
  pinchZoom,
  touchDistance,
  touchMidpoint,
  type Box,
  type Guides,
} from "../lib/canvas-math"
import type { EditorMode } from "./use-template-storage"

type Params = {
  design: Design
  setDesign: Dispatch<SetStateAction<Design>>
  commit: (before: Design) => void
  side: "front" | "back"
  mode: EditorMode
  moveMode: boolean
  setSelectedId: (id: string | null) => void
  groupIds: string[]
  setGroupIds: (ids: string[]) => void
  photoEditId: string | null
  cropId: string | null
  selectedId: string | null
  compact?: boolean
  onPinchStart?: () => void
  // 빈 곳을 눌렀다 뗐을 때(끌지 않고). 종이 안이면 true
  onPaperClick?: (onPaper: boolean) => void
}

export { MIN_ZOOM, MAX_ZOOM }
const DRAG_DEAD_ZONE_PX = 4

export function useCanvasInteraction({
  design,
  setDesign,
  commit,
  side,
  mode,
  moveMode,
  setSelectedId,
  groupIds,
  setGroupIds,
  cropId,
  photoEditId,
  selectedId,
  compact,
  onPinchStart,
  onPaperClick,
}: Params) {
  const [guides, setGuides] = useState<Guides | null>(null)
  const [zoom, setZoom] = useState(1)
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 })
  const svgRef = useRef<SVGSVGElement>(null)
  const canvasAreaRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    x: number
    y: number
    layer: Layer
    photo?: boolean
    handle?: string
    rotationStart?: number
    moved?: boolean
    added?: boolean
    group?: Layer[]
    groupBox?: Box
  } | null>(null)
  const capturedPointer = useRef<number | null>(null)
  const marqueeStart = useRef<{ x: number; y: number } | null>(null)
  const lastPress = useRef<{ id: string; at: number } | null>(null)
  const [marquee, setMarquee] = useState<Box | null>(null)
  const [panReady, setPanReady] = useState(false)
  const panning = moveMode || panReady
  const panningRef = useRef(panning)
  panningRef.current = panning
  const zoomAnchor = useRef<{
    x: number
    y: number
    u: number
    v: number
  } | null>(null)

  useEffect(() => {
    if (!canvasAreaRef.current) return
    // 스크롤바가 생기면 content-box 가 줄어 캔버스가 작아지고, 그러면 스크롤바가 사라져 다시 커지는 루프가 돈다
    const observer = new ResizeObserver(([entry]) =>
      setCanvasSize({
        width: entry.borderBoxSize[0].inlineSize - 64,
        height: entry.borderBoxSize[0].blockSize - 64,
      })
    )
    observer.observe(canvasAreaRef.current)
    return () => observer.disconnect()
  }, [compact])
  useEffect(() => {
    const area = canvasAreaRef.current
    if (!area) return
    const zoomWheel = (event: WheelEvent) => {
      if (!event.altKey && !event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // 트랙패드는 작은 delta 를 잔뜩 쏘므로 이벤트당 고정 10% 대신 delta 에 비례시킨다
      const delta = Math.max(-100, Math.min(100, event.deltaY))
      const rect = area.getBoundingClientRect()
      zoomAt(
        event.clientX - rect.left,
        event.clientY - rect.top,
        (value) => value * Math.exp(-delta * 0.002)
      )
    }
    area.addEventListener("wheel", zoomWheel, { passive: false })
    return () => area.removeEventListener("wheel", zoomWheel)
  }, [compact])

  useEffect(() => {
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || typing(event.target)) return
      event.preventDefault()
      setPanReady(true)
    }
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setPanReady(false)
    }
    // 스페이스를 누른 채 창을 벗어나면 keyup 이 오지 않아, 이후 모든 끌기가 화면 이동이 된다
    const reset = () => setPanReady(false)
    window.addEventListener("keydown", down)
    window.addEventListener("keyup", up)
    window.addEventListener("blur", reset)
    return () => {
      window.removeEventListener("keydown", down)
      window.removeEventListener("keyup", up)
      window.removeEventListener("blur", reset)
    }
  }, [])
  useEffect(() => {
    const area = canvasAreaRef.current
    if (!area) return
    area.style.cursor = panning ? "grab" : ""
  }, [panning, compact])
  useEffect(() => {
    const area = canvasAreaRef.current
    if (!area) return
    let start: { x: number; y: number; left: number; top: number } | null = null
    const press = (event: PointerEvent) => {
      if (!panningRef.current && event.button !== 1) return
      event.preventDefault()
      event.stopPropagation()
      start = {
        x: event.clientX,
        y: event.clientY,
        left: area.scrollLeft,
        top: area.scrollTop,
      }
      area.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      if (!start) return
      area.scrollLeft = start.left - (event.clientX - start.x)
      area.scrollTop = start.top - (event.clientY - start.y)
    }
    const release = () => {
      start = null
    }
    area.addEventListener("pointerdown", press, { capture: true })
    area.addEventListener("pointermove", move, { capture: true })
    area.addEventListener("pointerup", release, { capture: true })
    area.addEventListener("pointercancel", release, { capture: true })
    return () => {
      area.removeEventListener("pointerdown", press, { capture: true })
      area.removeEventListener("pointermove", move, { capture: true })
      area.removeEventListener("pointerup", release, { capture: true })
      area.removeEventListener("pointercancel", release, { capture: true })
    }
  }, [compact])

  useEffect(() => {
    const area = canvasAreaRef.current
    if (!area || !compact) return
    const fingers = new Map<number, { x: number; y: number }>()
    // 한 손가락이라도 떼면 남은 손가락이 모두 떨어질 때까지 아무것도 하지 않는다
    let settled = false
    let pinch: {
      zoom: number
      distance: number
      u: number
      v: number
    } | null = null
    const pair = () => {
      const [a, b] = Array.from(fingers.values())

      return { a, b }
    }
    const press = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (fingers.size < 2 && !settled) return
      event.preventDefault()
      event.stopPropagation()
      cancelDragRef.current()
      onPinchStartRef.current?.()
      if (fingers.size > 2 || pinch || settled) return
      const svg = svgRef.current
      if (!svg) return
      const { a, b } = pair()
      const mid = touchMidpoint(a, b)
      const rect = svg.getBoundingClientRect()
      pinch = {
        zoom: zoomRef.current,
        distance: Math.max(touchDistance(a, b), 1),
        u: (mid.x - rect.left) / rect.width,
        v: (mid.y - rect.top) / rect.height,
      }
    }
    const move = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) return
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      // 핀치 중이거나 손가락이 다 떨어지기 전에는 편집 핸들러가 이벤트를 보지 못하게 한다
      if (pinch || settled) event.stopPropagation()
      if (!pinch || fingers.size !== 2) return
      const { a, b } = pair()
      const mid = touchMidpoint(a, b)
      const areaRect = area.getBoundingClientRect()
      const at = { x: mid.x - areaRect.left, y: mid.y - areaRect.top }
      const next = pinchZoom(pinch, touchDistance(a, b))
      if (next !== zoomRef.current) {
        zoomAnchor.current = { ...at, u: pinch.u, v: pinch.v }
        setZoom(next)

        return
      }
      const scroll = anchoredScroll(
        pinch,
        at,
        {
          width: design.widthMm * canvasFitRef.current * next,
          height: design.heightMm * canvasFitRef.current * next,
        },
        padRef.current
      )
      area.scrollLeft = scroll.left
      area.scrollTop = scroll.top
    }
    const release = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) return
      if (pinch || settled) event.stopPropagation()
      fingers.delete(event.pointerId)
      if (pinch) settled = true
      pinch = null
      if (!fingers.size) settled = false
    }
    area.addEventListener("pointerdown", press, { capture: true })
    area.addEventListener("pointermove", move)
    area.addEventListener("pointerup", release)
    area.addEventListener("pointercancel", release)
    // 잡기가 풀린 손가락은 캔버스 밖에서 떨어질 수 있어 창에서도 받는다
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)

    return () => {
      area.removeEventListener("pointerdown", press, { capture: true })
      area.removeEventListener("pointermove", move)
      area.removeEventListener("pointerup", release)
      area.removeEventListener("pointercancel", release)
      window.removeEventListener("pointerup", release)
      window.removeEventListener("pointercancel", release)
    }
  }, [compact, design.widthMm, design.heightMm])

  const capture = (pointerId: number) => {
    capturedPointer.current = pointerId
    svgRef.current?.setPointerCapture(pointerId)
  }
  const point = (event: React.PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) * design.widthMm) / rect.width,
      y: ((event.clientY - rect.top) * design.heightMm) / rect.height,
    }
  }
  const movable = (layer: Layer) =>
    !layer.locked && !(mode === "customer" && layer.editable === false)
  const startMarquee = (event: React.PointerEvent) => {
    setSelectedId(null)
    if (moveMode) return
    marqueeStart.current = point(event)
    capture(event.pointerId)
  }
  const startDrag = (event: React.PointerEvent<SVGGElement>, layer: Layer) => {
    event.stopPropagation()
    if (photoEditId === layer.id && movable(layer)) {
      dragRef.current = { ...point(event), layer, photo: true }
      capture(event.pointerId)

      return
    }

    if (event.shiftKey) {
      // Shift+클릭으로 하나씩 더하거나 뺀다
      const base = groupIds.length ? groupIds : selectedId ? [selectedId] : []
      const next = base.includes(layer.id)
        ? base.filter((id) => id !== layer.id)
        : [...base, layer.id]
      setSelectedId(next.length === 1 ? next[0] : null)
      if (next.length > 1) setGroupIds(next)
      return
    }
    // 그룹 안 요소를 더블클릭했거나 이미 그 요소 하나만 골라 둔 상태면 그룹을 건너뛰고 그 요소를 다룬다.
    // pointerdown 의 event.detail 은 크롬에서 늘 0 이라 두 번 누른 간격으로 직접 잰다
    const pressedTwice =
      lastPress.current?.id === layer.id &&
      event.timeStamp - lastPress.current.at < 400
    lastPress.current = { id: layer.id, at: event.timeStamp }
    const enterGroup =
      !!layer.groupId && (pressedTwice || selectedId === layer.id)
    const merged = layer.groupId
      ? design[side].filter(
          (item) => item.groupId === layer.groupId && item.visible !== false
        )
      : []
    const group =
      merged.length > 1 && !groupIds.includes(layer.id)
        ? merged
        : design[side].filter((item) => groupIds.includes(item.id))
    if (
      !enterGroup &&
      group.length > 1 &&
      group.some((item) => item.id === layer.id)
    ) {
      if (!groupIds.includes(layer.id)) {
        setSelectedId(null)
        setGroupIds(group.map((item) => item.id))
      }
      if (moveMode) return
      dragRef.current = { ...point(event), layer, group }
      capture(event.pointerId)
      return
    }
    // 잠긴 요소(대개 종이를 덮는 배경) 위에서 끌면 여러 개 고르기를 시작한다. 안 그러면 배경 때문에 끌어서 고를 자리가 없다
    if (layer.locked && !moveMode) return startMarquee(event)
    setSelectedId(layer.id)
    if (
      moveMode ||
      layer.locked ||
      (mode === "customer" && layer.editable === false)
    )
      return
    const p = point(event)
    if (event.ctrlKey || event.metaKey) {
      const copy = {
        ...layer,
        id: crypto.randomUUID(),
        name: `${layer.name} 복사`,
        locked: false,
      }
      setDesign((old) => {
        const index = old[side].findIndex((item) => item.id === layer.id)
        const next = [...old[side]]
        next.splice(index + 1, 0, copy)
        return { ...old, [side]: next }
      })
      setSelectedId(copy.id)
      dragRef.current = { ...p, layer: copy, added: true }
    } else dragRef.current = { ...p, layer }
    capture(event.pointerId)
  }
  const startResize = (
    event: React.PointerEvent<SVGElement>,
    layer: Layer,
    handle: string
  ) => {
    event.stopPropagation()
    if (layer.locked || (mode === "customer" && layer.editable === false))
      return
    const p = point(event)
    dragRef.current = {
      ...p,
      layer,
      handle,
      rotationStart:
        handle === "rotate"
          ? Math.atan2(
              p.y - layer.y - layer.height / 2,
              p.x - layer.x - layer.width / 2
            )
          : undefined,
    }
    capture(event.pointerId)
  }
  const startGroupResize = (
    event: React.PointerEvent<SVGElement>,
    handle: string
  ) => {
    event.stopPropagation()
    const group = design[side].filter((item) => groupIds.includes(item.id))
    if (group.length < 2 || group.some((item) => !movable(item))) return
    const box = unionBounds(group)
    dragRef.current = {
      ...point(event),
      layer: group[0],
      handle,
      group,
      groupBox: box,
    }
    capture(event.pointerId)
  }
  // 끌고 있는 것 말고 다른 요소들 — 붙일 기준선이 된다
  const snapTargets = (except: string[]) =>
    design[side]
      .filter((item) => item.visible !== false && !except.includes(item.id))
      .map(layerBounds)
  const snapThreshold = () => 6 / (canvasFit * zoom)
  const moveDrag = (event: React.PointerEvent<SVGSVGElement>) => {
    const start = marqueeStart.current
    if (start) {
      const p = point(event)
      setMarquee({
        x0: Math.min(start.x, p.x),
        y0: Math.min(start.y, p.y),
        x1: Math.max(start.x, p.x),
        y1: Math.max(start.y, p.y),
      })
      return
    }
    if (!dragRef.current) return
    const p = point(event)
    const { layer, x, y, handle, rotationStart, group, groupBox } =
      dragRef.current
    // 클릭할 때 손이 몇 px 떨린 것은 끌기로 치지 않는다. 손잡이를 찍기만 해도 글자 크기가 줄어들었다
    if (
      !dragRef.current.moved &&
      Math.hypot(p.x - x, p.y - y) < DRAG_DEAD_ZONE_PX / (canvasFit * zoom)
    )
      return
    dragRef.current.moved = true
    if (dragRef.current.photo) {
      // 옛 배치의 전환도 첫 드래그에 묶고, undo에는 변환 전 레이어를 남긴다.
      const offsets = layer.crop
        ? { imageOffsetMode: "cover" as const }
        : photoEditOffsets(layer)

      setDesign((old) =>
        updateLayer(old, side, layer.id, {
          ...offsets,
          ...panPhoto({ ...layer, ...offsets }, p.x - x, p.y - y),
        })
      )

      return
    }

    if (group && handle === "rotate" && groupBox) {
      const center = {
        x: (groupBox.x0 + groupBox.x1) / 2,
        y: (groupBox.y0 + groupBox.y1) / 2,
      }
      const degrees =
        ((Math.atan2(p.y - center.y, p.x - center.x) -
          Math.atan2(y - center.y, x - center.x)) *
          180) /
        Math.PI
      const turned = new Map(
        group.map((from) => [from.id, rotateLayer(from, center, degrees)])
      )

      // 저장할 수 없는 자리로 나가는 각도에서는 멈춘다
      if (
        Array.from(turned.values()).some(
          (item) =>
            item.x < -design.widthMm ||
            item.y < -design.heightMm ||
            item.x > design.widthMm * 2 ||
            item.y > design.heightMm * 2
        )
      ) {
        return
      }

      setDesign((old) => ({
        ...old,
        [side]: old[side].map((item) => ({ ...item, ...turned.get(item.id) })),
      }))

      return
    }

    if (group && handle && groupBox) {
      const fake = {
        ...layer,
        rotation: 0,
        x: groupBox.x0,
        y: groupBox.y0,
        width: groupBox.x1 - groupBox.x0,
        height: groupBox.y1 - groupBox.y0,
      }
      const next = resizeLayerFromHandle(
        fake,
        handle,
        p.x - x,
        p.y - y,
        design.widthMm * 2,
        design.heightMm * 2,
        event.shiftKey
      )
      const to = {
        x0: next.x ?? fake.x,
        y0: next.y ?? fake.y,
        x1: (next.x ?? fake.x) + (next.width ?? fake.width),
        y1: (next.y ?? fake.y) + (next.height ?? fake.height),
      }
      setDesign((old) => ({
        ...old,
        [side]: old[side].map((item) => {
          const from = group.find((member) => member.id === item.id)
          return from
            ? {
                ...item,
                ...stretchText(from, scaleIntoBox(from, groupBox, to)),
              }
            : item
        }),
      }))
      return
    }
    if (group) {
      const box = unionBounds(group)
      const snap = event.altKey
        ? { dx: 0, dy: 0, guides: null }
        : snapBox(
            {
              x0: box.x0 + p.x - x,
              x1: box.x1 + p.x - x,
              y0: box.y0 + p.y - y,
              y1: box.y1 + p.y - y,
            },
            snapTargets(group.map((item) => item.id)),
            design,
            snapThreshold()
          )
      setGuides(snap.guides)
      setDesign((old) => {
        const dx = Math.max(
          ...group.map((item) => -old.widthMm - item.x),
          Math.min(
            ...group.map((item) => old.widthMm * 2 - item.x),
            p.x - x + snap.dx
          )
        )
        const dy = Math.max(
          ...group.map((item) => -old.heightMm - item.y),
          Math.min(
            ...group.map((item) => old.heightMm * 2 - item.y),
            p.y - y + snap.dy
          )
        )
        return {
          ...old,
          [side]: old[side].map((item) => {
            const from = group.find((member) => member.id === item.id)
            return from
              ? { ...item, x: mm(from.x + dx), y: mm(from.y + dy) }
              : item
          }),
        }
      })
      return
    }
    const rad = ((layer.rotation ?? 0) * Math.PI) / 180
    const dx = p.x - x,
      dy = p.y - y
    const localDx =
      (dx * Math.cos(rad) + dy * Math.sin(rad)) * (layer.flipX ? -1 : 1)
    const localDy =
      (-dx * Math.sin(rad) + dy * Math.cos(rad)) * (layer.flipY ? -1 : 1)
    // 선 끝점·꺾임점: 끈 점만 옮기고 상자·회전은 점들에서 다시 만든다
    if (handle?.startsWith("line-")) {
      const points = lineWorldPoints(layer)
      const index = Number(handle.slice(5))
      if (points.length === 2)
        points.splice(1, 0, {
          x: (points[0].x + points[1].x) / 2,
          y: (points[0].y + points[1].y) / 2,
        })
      points[index] = { x: points[index].x + dx, y: points[index].y + dy }
      const bent = index === 1 || !!layer.linePath
      setDesign((old) =>
        updateLayer(old, side, layer.id, {
          ...lineFromPoints(
            bent ? points : [points[0], points[2]],
            lineWidth(layer) * 5
          ),
          flipX: undefined,
          flipY: undefined,
        })
      )
      return
    }
    if (cropId === layer.id && handle !== "rotate") {
      setDesign((old) =>
        updateLayer(
          old,
          side,
          layer.id,
          handle
            ? cropToBox(
                layer,
                resizeLayerFromHandle(
                  layer,
                  handle,
                  localDx,
                  localDy,
                  old.widthMm,
                  old.heightMm,
                  event.shiftKey
                ) as { x: number; y: number; width: number; height: number }
              )
            : panCrop(layer, localDx, localDy)
        )
      )
      return
    }
    const snap =
      handle || event.altKey
        ? { dx: 0, dy: 0, guides: null }
        : snapBox(
            layerBounds({ ...layer, x: layer.x + dx, y: layer.y + dy }),
            snapTargets([layer.id]),
            design,
            snapThreshold()
          )
    setGuides(snap.guides)
    setDesign((old) =>
      updateLayer(old, side, layer.id, {
        ...(handle === "rotate" && rotationStart !== undefined
          ? {
              rotation: mm(
                Math.max(
                  -360,
                  Math.min(
                    360,
                    (layer.rotation ?? 0) +
                      ((Math.atan2(
                        p.y - layer.y - layer.height / 2,
                        p.x - layer.x - layer.width / 2
                      ) -
                        rotationStart) *
                        180) /
                        Math.PI
                  )
                )
              ),
            }
          : handle
            ? stretchText(
                layer,
                resizeLayerFromHandle(
                  layer,
                  handle,
                  localDx,
                  localDy,
                  old.widthMm,
                  old.heightMm,
                  event.shiftKey
                )
              )
            : {
                x: mm(
                  Math.max(
                    -old.widthMm,
                    Math.min(old.widthMm * 2, layer.x + p.x - x + snap.dx)
                  )
                ),
                y: mm(
                  Math.max(
                    -old.heightMm,
                    Math.min(old.heightMm * 2, layer.y + p.y - y + snap.dy)
                  )
                ),
              }),
      })
    )
  }
  // 두 번째 손가락이 닿으면 끌던 것을 시작 값으로 되돌린다. 기록은 남기지 않는다
  const releaseCapture = () => {
    const svg = svgRef.current
    const id = capturedPointer.current
    capturedPointer.current = null
    if (svg && id !== null && svg.hasPointerCapture?.(id))
      svg.releasePointerCapture(id)
  }
  const cancelDrag = () => {
    setGuides(null)
    if (marqueeStart.current) {
      marqueeStart.current = null
      setMarquee(null)
    }
    releaseCapture()
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    const group = drag.group
    if (group) {
      setDesign((old) => ({
        ...old,
        [side]: old[side].map(
          (layer) => group.find((item) => item.id === layer.id) ?? layer
        ),
      }))
    } else if (drag.added) {
      setDesign((old) => ({
        ...old,
        [side]: old[side].filter((layer) => layer.id !== drag.layer.id),
      }))
    } else {
      setDesign((old) => ({
        ...old,
        [side]: old[side].map((layer) =>
          layer.id === drag.layer.id ? drag.layer : layer
        ),
      }))
    }
  }
  const cancelDragRef = useRef(cancelDrag)
  const onPinchStartRef = useRef(onPinchStart)
  onPinchStartRef.current = onPinchStart
  cancelDragRef.current = cancelDrag
  const endDrag = () => {
    setGuides(null)
    if (marqueeStart.current) {
      const start = marqueeStart.current
      marqueeStart.current = null
      setMarquee(null)
      if (!marquee)
        return onPaperClick?.(
          start.x >= 0 &&
            start.y >= 0 &&
            start.x <= design.widthMm &&
            start.y <= design.heightMm
        )
      // 걸치기만 해도 고르면 종이를 덮는 큰 요소가 늘 딸려 온다. 네모 안에 다 들어온 것만 고른다
      const hits = design[side].filter((layer) => {
        if (layer.visible === false || !movable(layer)) return false
        const b = layerBounds(layer)
        return (
          b.x0 >= marquee.x0 &&
          b.x1 <= marquee.x1 &&
          b.y0 >= marquee.y0 &&
          b.y1 <= marquee.y1
        )
      })
      const groups = new Set(hits.map((layer) => layer.groupId).filter(Boolean))
      const picked = design[side].filter(
        (layer) =>
          hits.includes(layer) || (!!layer.groupId && groups.has(layer.groupId))
      )
      if (picked.length === 1) setSelectedId(picked[0].id)
      else if (picked.length > 1) setGroupIds(picked.map((layer) => layer.id))
      return
    }
    const drag = dragRef.current
    dragRef.current = null
    const group = drag?.group
    if (group) {
      if (!drag.moved) return
      commit({
        ...design,
        [side]: design[side].map(
          (layer) => group.find((item) => item.id === layer.id) ?? layer
        ),
      })
      return
    }
    if (drag?.added) {
      const withoutCopy = {
        ...design,
        [side]: design[side].filter((layer) => layer.id !== drag.layer.id),
      }
      if (drag.moved) commit(withoutCopy)
      else setDesign(withoutCopy)
      return
    }
    if (!drag?.moved) return
    commit({
      ...design,
      [side]: design[side].map((layer) =>
        layer.id === drag.layer.id ? drag.layer : layer
      ),
    })
  }
  useEffect(() => {
    if (dragRef.current?.photo && dragRef.current.layer.id !== photoEditId) {
      endDrag()
    }
  }, [photoEditId])

  const canvasFit = fitScale(
    canvasSize,
    design,
    compact ? COMPACT_FIT_MARGIN : FIT_MARGIN
  )
  const handleSize = 9 / (canvasFit * zoom)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const canvasFitRef = useRef(canvasFit)
  canvasFitRef.current = canvasFit
  // 캔버스 둘레에 화면 한 장만큼 여백을 둬서 어느 방향으로든 끌어 옮길 수 있게 한다
  const pad = {
    x: Math.max(canvasSize.width, 0),
    y: Math.max(canvasSize.height, 0),
  }

  const padRef = useRef(pad)
  padRef.current = pad

  // (x, y) 화면 지점 아래의 디자인 좌표가 확대 후에도 그 자리에 남게 스크롤을 맞춘다
  function zoomAt(x: number, y: number, next: (value: number) => number) {
    const area = canvasAreaRef.current
    const svg = svgRef.current
    if (!area || !svg) return
    const rect = svg.getBoundingClientRect()
    const areaRect = area.getBoundingClientRect()
    zoomAnchor.current = {
      x,
      y,
      u: (areaRect.left + x - rect.left) / rect.width,
      v: (areaRect.top + y - rect.top) / rect.height,
    }
    setZoom((value) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next(value))))
  }
  const zoomBy = (factor: number) => {
    const area = canvasAreaRef.current
    if (!area) return
    zoomAt(
      area.clientWidth / 2,
      area.clientHeight / 2,
      (value) => value * factor
    )
  }
  const zoomReset = () => {
    zoomAnchor.current = null
    setZoom(1)
    centerRef.current = true
  }
  const centerRef = useRef(true)
  useLayoutEffect(() => {
    centerRef.current = true
  }, [canvasSize.width, canvasSize.height, design.widthMm, design.heightMm])
  useLayoutEffect(() => {
    const area = canvasAreaRef.current
    const svg = svgRef.current
    if (!area || !svg) return
    const anchor = zoomAnchor.current
    zoomAnchor.current = null
    const width = design.widthMm * canvasFit * zoom
    const height = design.heightMm * canvasFit * zoom
    if (anchor && !centerRef.current) {
      const scroll = anchoredScroll(anchor, anchor, { width, height }, pad)
      area.scrollLeft = scroll.left
      area.scrollTop = scroll.top
      return
    }
    if (!centerRef.current) return
    centerRef.current = false
    area.scrollLeft = pad.x + width / 2 - area.clientWidth / 2
    area.scrollTop = pad.y + height / 2 - area.clientHeight / 2
  })

  return {
    zoom,
    setZoom,
    svgRef,
    canvasAreaRef,
    marquee,
    layerBounds,
    startMarquee,
    startDrag,
    startResize,
    moveDrag,
    endDrag,
    cancelDrag,
    canvasFit,
    handleSize,
    panning,
    guides,
    startGroupResize,
    pad,
    zoomBy,
    zoomReset,
  }
}
