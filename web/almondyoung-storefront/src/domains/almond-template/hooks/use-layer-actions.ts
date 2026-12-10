import { useEffect, useRef, useState } from "react"
import { PRINT_PRODUCTS, PRINT_SPECS } from "../lib/catalog"
import {
  layerImageDpi,
  newDesign,
  parseDesign,
  type Design,
  type Layer,
} from "../lib/document"
import {
  isAutoTextName,
  makeLayer,
  MIN_LAYER_MM,
  mm,
  replaceEverywhere,
  textLayerName,
} from "../lib/layer"
import { unionBounds } from "../lib/canvas-math"
import { stretchText, textBoxFor } from "../components/graphic"
import {
  groupMergedLayers,
  isVectorMerge,
  mergeDownReason as mergeReason,
  rasterMergedLayer,
  replaceMergedLayers,
  unitedShape,
} from "../lib/merge-layers"
import { reportFailure } from "./use-auth-retry"

// 바뀌면 글자 덩치가 달라지는 속성. 이때 상자를 글자에 다시 맞춘다
const TEXT_SHAPE_KEYS = new Set([
  "text",
  "fontFamily",
  "fontWeight",
  "italic",
  "fontSize",
  "lineHeight",
  "widthScale",
])
import type { EditorMode } from "./use-template-storage"

// 복사해 둔 레이어를 다른 탭의 편집기에서도 붙여 넣을 수 있게 브라우저 저장소에 둔다
const COPIED_KEY = "almond-template:copied"

const readCopied = (): Layer[] => {
  try {
    return JSON.parse(localStorage.getItem(COPIED_KEY) ?? "[]")
  } catch {
    return []
  }
}

type Params = {
  design: Design
  change: (design: Design) => void
  side: "front" | "back"
  layers: Layer[]
  selected: Layer | undefined
  mode: EditorMode
  productId: string
  size: string
  setSelectedId: (id: string | null) => void
  setMessage: (message: string) => void
  group: Layer[]
  setGroupIds: (ids: string[]) => void
}

const fitsDesign = (next: Design) => {
  try {
    parseDesign(next)

    return true
  } catch {
    return false
  }
}

const tryUnite = (lower: Layer, upper: Layer) => {
  try {
    return unitedShape(lower, upper)
  } catch (error) {
    reportFailure(error, "layer_unite")

    return null
  }
}

export function useLayerActions({
  design,
  change,
  side,
  layers,
  selected,
  mode,
  productId,
  size,
  setSelectedId,
  setMessage,
  group,
  setGroupIds,
}: Params) {
  const [copied, setCopiedState] = useState<Layer[]>([])
  const [merging, setMerging] = useState(false)
  const mergePending = useRef(false)
  const current = useRef({ design, side, mode })
  current.current = { design, side, mode }

  const mergeDownReason = (id: string) =>
    mergeReason(layers, id, mode) ||
    (merging ? "레이어를 병합하고 있습니다" : "")

  const mergeDown = async (id: string) => {
    const reason = mergeDownReason(id)

    if (reason || mergePending.current) {
      return
    }

    const index = layers.findIndex((layer) => layer.id === id)

    if (isVectorMerge(layers[index - 1], layers[index])) {
      const united = tryUnite(layers[index - 1], layers[index])

      const next = united && {
        ...design,
        [side]: replaceMergedLayers(layers, id, united),
      }

      if (united && next && fitsDesign(next)) {
        change(next)
        setSelectedId(united.id)
        setMessage("두 도형을 하나로 합쳤습니다.")

        return
      }

      change({ ...design, [side]: groupMergedLayers(layers, id) })
      setMessage(
        "여러 색이 든 클립아트나 아주 복잡한 모양은 한 도형으로 합칠 수 없어 그룹으로 묶었습니다."
      )

      return
    }

    mergePending.current = true
    setMerging(true)

    try {
      const merged = await rasterMergedLayer(
        design,
        layers[index - 1],
        layers[index]
      )

      if (
        current.current.design !== design ||
        current.current.side !== side ||
        current.current.mode !== mode
      ) {
        setMessage(
          "편집 내용이 바뀌어 병합을 취소했습니다. 다시 시도해 주세요."
        )

        return
      }

      const next = {
        ...design,
        [side]: replaceMergedLayers(layers, id, merged),
      }

      parseDesign(next)
      change(next)
      setSelectedId(merged.id)
      setMessage(
        layerImageDpi(design.kind, merged) <
          PRINT_SPECS[design.kind].minImageDpi
          ? "레이어를 병합했습니다. 이미지 크기 제한으로 해상도가 낮아졌으니 인쇄 전에 확인해 주세요."
          : "아래 레이어와 병합했습니다."
      )
    } catch (error) {
      reportFailure(error, "layer_merge")
      setMessage(
        "레이어를 병합하지 못했습니다. 이미지 용량(4MB), 레이어 크기와 연결 상태를 확인해 주세요."
      )
    } finally {
      mergePending.current = false
      setMerging(false)
    }
  }

  useEffect(() => {
    setCopiedState(readCopied())
    const sync = (event: StorageEvent) => {
      if (event.key === COPIED_KEY) setCopiedState(readCopied())
    }
    window.addEventListener("storage", sync)

    return () => window.removeEventListener("storage", sync)
  }, [])

  const setCopied = (items: Layer[]) => {
    setCopiedState(items)
    try {
      localStorage.setItem(COPIED_KEY, JSON.stringify(items))
    } catch {
      // 저장 전 큰 사진은 저장소 한도를 넘는다. 다른 탭에 옛 복사본이 붙지 않게 비운다
      try {
        localStorage.removeItem(COPIED_KEY)
      } catch {}
      setMessage(
        "사진이 커서 이 탭에서만 붙여 넣을 수 있어요. 시안을 저장한 뒤 복사하면 다른 탭에도 붙여 넣을 수 있어요."
      )
    }
  }

  const fitText = (layer: Layer): Layer =>
    layer.type === "text"
      ? { ...layer, ...textBoxFor(layer, layer.fontSize ?? 10, design) }
      : layer
  const canEdit = (layer: Layer) =>
    !layer.locked && (mode === "designer" || layer.editable !== false)
  // 하나씩 바꿀 때처럼 글꼴이 바뀐 글상자는 새 글꼴 폭에 맞춰 다시 잰다
  const replaceAll = (patchOf: (layer: Layer) => Partial<Layer>) =>
    change(
      replaceEverywhere(design, canEdit, (layer) => {
        const given = patchOf(layer)
        return layer.type === "text" &&
          Object.keys(given).some((key) => TEXT_SHAPE_KEYS.has(key))
          ? fitText({ ...layer, ...given })
          : given
      })
    )
  const patchLayers = (
    ids: string[],
    value: Partial<Layer> | ((layer: Layer) => Partial<Layer>)
  ) =>
    change({
      ...design,
      [side]: layers.map((layer) => {
        if (!ids.includes(layer.id)) return layer
        const given = typeof value === "function" ? value(layer) : value
        const next =
          "text" in given && !("name" in given) && isAutoTextName(layer)
            ? { ...given, name: textLayerName(given.text) }
            : given
        const reshapes =
          layer.type === "text" &&
          !("width" in next) &&
          Object.keys(next).some((key) => TEXT_SHAPE_KEYS.has(key))
        return reshapes ? fitText({ ...layer, ...next }) : { ...layer, ...next }
      }),
    })
  const patch = (id: string, value: Partial<Layer>) => patchLayers([id], value)
  // 화면 기준으로 뒤집는다. 회전한 요소는 각도도 거울 쪽으로 바꾸고, 여러 개면 묶음 가운데를 축으로 자리도 바꾼다
  const flipLayers = (targets: Layer[], axis: "x" | "y") => {
    const movable = targets.filter(canEdit)
    if (!movable.length) return
    const box = unionBounds(movable)
    patchLayers(
      movable.map((layer) => layer.id),
      (layer) => ({
        ...(axis === "x"
          ? {
              flipX: !layer.flipX,
              x: mm(box.x0 + box.x1 - layer.x - layer.width),
            }
          : {
              flipY: !layer.flipY,
              y: mm(box.y0 + box.y1 - layer.y - layer.height),
            }),
        rotation: layer.rotation ? -layer.rotation : layer.rotation,
      })
    )
  }
  const add = (type: Layer["type"], extra: Partial<Layer> = {}) => {
    const base = { ...makeLayer(type, design), ...extra }
    const layer = fitText(
      type === "text" && !extra.name
        ? { ...base, name: textLayerName(base.text) }
        : base
    )
    change({ ...design, [side]: [...layers, layer] })
    setSelectedId(layer.id)

    return layer.id
  }
  const editable =
    selected &&
    !selected.locked &&
    (mode === "designer" || selected.editable !== false)
  const removeSelected = () => {
    if (!selected || !editable) return
    change({
      ...design,
      [side]: layers.filter((layer) => layer.id !== selected.id),
    })
    setSelectedId(null)
  }
  // 여러 개를 골랐으면 그 묶음을 통째로 복사한다. 합친 묶음은 붙여넣은 쪽도 새 묶음으로 합쳐 둔다
  // 고객은 잠기거나 못 바꾸는 요소를 묶음째 복제·삭제해도 그것만 빠진다
  const unprotected = (layer: Layer) => mode === "designer" || canEdit(layer)
  const copySelected = () => {
    if (group.length > 1) setCopied(group.filter(unprotected))
    else if (selected) setCopied([selected])
  }
  const pasteLayers = (items: Layer[], followCopy: boolean) => {
    if (!items.length) return
    const groupIds = new Map<string, string>()
    const pasted = items.map((layer) => ({
      ...layer,
      id: crypto.randomUUID(),
      x: layer.x + 5,
      y: layer.y + 5,
      name: `${layer.name} 복사`,
      locked: false,
      groupId:
        layer.groupId &&
        (groupIds.get(layer.groupId) ??
          groupIds.set(layer.groupId, crypto.randomUUID()).get(layer.groupId)),
    }))
    change({ ...design, [side]: [...layers, ...pasted] })
    // 다시 붙이면 또 5mm 옆에 놓이게 복사본을 따라간다. 복제는 복사해 둔 것을 건드리지 않는다
    if (followCopy) setCopied(pasted)
    if (pasted.length === 1) setSelectedId(pasted[0].id)
    else {
      setSelectedId(null)
      setGroupIds(pasted.map((layer) => layer.id))
    }
  }
  const pasteCopied = () => pasteLayers(copied, true)
  const duplicateSelected = () =>
    pasteLayers(
      group.length > 1 ? group.filter(unprotected) : selected ? [selected] : [],
      false
    )
  const cutSelected = () => {
    copySelected()
    if (group.length > 1) {
      change({
        ...design,
        [side]: layers.filter(
          (layer) => !group.includes(layer) || !unprotected(layer)
        ),
      })
      setSelectedId(null)
    } else removeSelected()
  }
  // 여럿이면 서로의 순서는 그대로 둔 채 한 덩어리로 옮긴다
  const setOrder = (position: "top" | "up" | "down" | "bottom") => {
    const targets =
      group.length > 1 ? group.filter(canEdit) : selected ? [selected] : []
    if (!targets.length) return
    const moving = layers.filter((layer) => targets.includes(layer))
    const rest = layers.filter((layer) => !targets.includes(layer))
    const restBelow = (layer: Layer) =>
      rest.filter((item) => layers.indexOf(item) < layers.indexOf(layer)).length
    const from = restBelow(moving[0])
    const target =
      position === "top"
        ? rest.length
        : position === "bottom"
          ? 0
          : position === "up"
            ? Math.min(restBelow(moving[moving.length - 1]) + 1, rest.length)
            : Math.max(0, from - 1)
    const next = [...rest.slice(0, target), ...moving, ...rest.slice(target)]
    change({ ...design, [side]: next })
    setMessage(
      next.every((layer, i) => layer === layers[i])
        ? "이미 해당 위치에 있습니다."
        : moving.length > 1
          ? `${moving.length}개 요소를 옮겼습니다.`
          : `${moving[0].name}: ${target + 1}/${next.length}번째 레이어로 이동했습니다.`
    )
  }
  const applyStarter = (id: string) => {
    if (productId && id !== productId) return
    const item = PRINT_PRODUCTS[id]
    if (!item) return
    const next = newDesign(item.kind, id)
    next.title = item.title
    const requestedSize = PRINT_SPECS[item.kind].sizes.find(
      ([w, h]) => `${w}x${h}` === size
    )
    if (requestedSize) [next.widthMm, next.heightMm] = requestedSize
    const title = makeLayer("text", next)
    title.name = "제목"
    title.text = item.title.replace(/\s*\d+\s*$/, "")
    title.x = next.widthMm * 0.1
    title.y = next.heightMm * 0.22
    title.width = next.widthMm * 0.8
    title.height = next.heightMm * 0.18
    title.fontSize = Math.min(next.widthMm / 8, next.heightMm / 8)
    title.align = "center"
    title.fontWeight = "bold"
    const detail = makeLayer("text", next)
    detail.name = "고객 편집 문구"
    detail.text = "이벤트 내용과 연락처를 입력하세요"
    detail.x = next.widthMm * 0.12
    detail.y = next.heightMm * 0.53
    detail.width = next.widthMm * 0.76
    detail.height = next.heightMm * 0.1
    detail.fontSize = Math.min(next.widthMm / 18, next.heightMm / 18)
    detail.align = "center"
    change({ ...next, front: [title, detail] })
    setSelectedId(null)
    setMessage("시작 시안을 불러왔습니다. 인쇄 전 내용과 규격을 확인하세요.")
  }
  const setGeometry = (field: "x" | "y" | "width" | "height", raw: number) => {
    if (!selected || !Number.isFinite(raw)) return

    const limit =
      field === "x" || field === "width" ? design.widthMm : design.heightMm
    const value = Math.max(
      field === "width" || field === "height" ? MIN_LAYER_MM : -limit,
      Math.min(raw, limit * 2)
    )

    if (field === "x" || field === "y")
      return patch(selected.id, { [field]: value })

    // 글상자 크기를 숫자로 바꿔도 손잡이로 끌 때처럼 장평·글자 크기로 채운다. 안 그러면 글자만 줄고 패널 크기 값은 그대로다
    patch(
      selected.id,
      stretchText(selected, {
        width: selected.width,
        height: selected.height,
        [field]: value,
      })
    )
  }

  return {
    mergeDown,
    mergeDownReason,
    copied,
    patch,
    patchLayers,
    replaceAll,
    flipLayers,
    canEdit,
    add,
    editable,
    removeSelected,
    copySelected,
    pasteCopied,
    duplicateSelected,
    cutSelected,
    setOrder,
    applyStarter,
    setGeometry,
  }
}
