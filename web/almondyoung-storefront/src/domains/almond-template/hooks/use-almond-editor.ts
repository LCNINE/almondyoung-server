import { useCallback, useEffect, useRef, useState } from "react"
import type { OrderChoice } from "../lib/order-choice"
import { PRINT_PRODUCTS, PRINT_SPECS, type PrintKind } from "../lib/catalog"
import type { TemplateProduct } from "../lib/template-product"
import {
  layerImageDpi,
  SHAPE_TEXT_TYPES,
  updateLayer,
  newDesign,
  bleedGaps,
  printIssues,
  printWarnings,
  printsBack,
  sideBackground,
  withBackgroundImage,
  type Design,
  type Layer,
} from "../lib/document"
import { mm, nextGroupName } from "../lib/layer"
import { hasFailedFont } from "../lib/fonts"
import { useCanvasInteraction } from "./use-canvas-interaction"
import { useCompactLayout } from "./use-compact-layout"
import { useDesignHistory } from "./use-design-history"
import { useEditorShortcuts } from "./use-editor-shortcuts"
import { useImageTools } from "./use-image-tools"
import { useLayerActions } from "./use-layer-actions"
import { usePenTool } from "./use-pen-tool"
import { useAuthRetry } from "./use-auth-retry"
import { useSignedIn } from "./use-signed-in"
import { useToastState } from "./use-toast-state"
import { useDesignOrder } from "./use-design-order"
import { useTemplateExport } from "./use-template-export"
import { useConfirmState } from "./use-confirm"
import { useTemplateStorage, type EditorMode } from "./use-template-storage"

export type Side = "front" | "back"
export type PropSheet = "text" | "font" | "size" | "color"

export type EditorTool =
  | "spec"
  | "text"
  | "image"
  | "background"
  | "template"
  | "layers"
  | "shape"
  | "clipart"
  | "qr"
  | "mywork"
  | "draw"
export type AlmondEditorProps = {
  productId?: string
  kind?: PrintKind
  templateProduct?: TemplateProduct
  mode?: EditorMode
  variantId?: string
  size?: string
  templateId?: string
  savedId?: string
  initialDesign?: Design
  resume?: boolean
  signedIn?: boolean
  choice?: OrderChoice
  phoneHint?: boolean
}

export function useAlmondEditor({
  phoneHint = false,
  productId = "",
  kind: initialKind,
  templateProduct,
  mode = "customer",
  variantId = "",
  size = "",
  templateId = "",
  savedId = "",
  initialDesign,
  resume = false,
  signedIn: initialSignedIn = true,
  choice,
}: AlmondEditorProps) {
  // 게시한 상품은 PRINT_PRODUCTS 에 없어 상품 페이지가 찾아 준 인쇄 유형과 시안 크기로 시작한다
  const kind =
    templateProduct?.kind ??
    initialKind ??
    PRINT_PRODUCTS[productId]?.kind ??
    "pet"
  const {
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
  } = useDesignHistory(() => {
    if (initialDesign) return initialDesign
    const initial = newDesign(kind, productId)
    const matched =
      PRINT_SPECS[initial.kind].sizes.find(([w, h]) => `${w}x${h}` === size) ??
      templateProduct?.size
    if (matched) [initial.widthMm, initial.heightMm] = matched
    return initial
  })
  const [side, setSide] = useState<Side>("front")
  const [removedBack, setRemovedBack] = useState<Pick<
    Design,
    "back" | "backBackground"
  > | null>(null)
  const [selectedId, selectOne] = useState<string | null>(null)
  const [groupIds, setGroupIds] = useState<string[]>([])
  // 배경 이미지는 레이어가 아니라서 따로 고른다. 요소·그룹을 고르거나 선택을 풀면 같이 풀린다
  const [backgroundSelected, setBackgroundSelected] = useState(false)
  const setSelectedId = useCallback((id: string | null) => {
    selectOne(id)
    setGroupIds([])
    setBackgroundSelected(false)
  }, [])
  const [guideMenuOpen, setGuideMenuOpen] = useState(false)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [showRuler, setShowRuler] = useState(false)
  const [showCutline, setShowCutline] = useState(true)
  const [showSafety, setShowSafety] = useState(true)
  const { toast, setMessage, dismissMessage } = useToastState()
  const message = toast.text
  const [tool, setTool] = useState<EditorTool>(
    mode === "customer" ? "image" : "template"
  )
  const [panelOpen, setPanelOpen] = useState(true)
  const compact = useCompactLayout(mode, phoneHint)
  const [propSheet, setPropSheet] = useState<PropSheet | null>(null)
  useEffect(() => setPropSheet(null), [selectedId, groupIds.length])
  // 폰 배치에서 닫은 패널이 PC 배치로 넘어오지 않게 들어가기 전 상태를 기억한다
  const widePanelOpen = useRef(panelOpen)
  const wasCompact = useRef(false)
  useEffect(() => {
    if (compact === wasCompact.current) return

    wasCompact.current = compact
    if (compact) {
      widePanelOpen.current = panelOpen
      setPanelOpen(false)

      return
    }

    setPanelOpen(widePanelOpen.current)
  }, [compact])
  const [textDialog, setTextDialog] = useState<string | null>(null)
  const [issues, setIssues] = useState<string[]>([])
  // 고객은 처음부터, 디자이너는 인쇄 전 확인에 한 번 걸린 뒤부터 캔버스에 안전영역 밖 상자를 빨갛게 보여준다
  const [safetyChecked, setSafetyChecked] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [helpTab, setHelpTab] = useState<
    "editing" | "shortcuts" | "image" | "print"
  >("editing")
  const [moveMode, setMoveMode] = useState(false)
  // 레이어 패널에서 고른 레이어. 위에 다른 레이어가 겹쳐 있어도 캔버스에서 이 레이어만 끌린다
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  // 레이어 패널에서 편집 버튼으로 들어오면 레이어 패널 자리에 속성을 보여 준다
  const [layerInspect, setLayerInspect] = useState(false)
  useEffect(() => {
    if (selectedId === pinnedId) return
    setPinnedId(null)
    setLayerInspect(false)
  }, [selectedId])
  const [previewSide, setPreviewSide] = useState<Side>("front")
  const [preview, setPreview] = useState(false)
  const backPrinted = printsBack(design)
  const hasBack =
    PRINT_SPECS[design.kind].duplex || backPrinted || !!removedBack
  useEffect(() => {
    if (backPrinted) setRemovedBack(null)
  }, [backPrinted])
  useEffect(() => {
    setRemovedBack(null)
  }, [design.productId, design.kind])
  useEffect(() => {
    if (hasBack) return
    setSide("front")
    setPreviewSide("front")
  }, [hasBack])
  const removeBack = () => {
    setRemovedBack({ back: design.back, backBackground: design.backBackground })
    change({ ...design, back: [], backBackground: { background: "#ffffff" } })
    setSide("front")
    setSelectedId(null)
  }
  const restoreBack = () => {
    if (!removedBack) return
    change({ ...design, ...removedBack })
    setRemovedBack(null)
  }
  const layers = design[side]
  const selected = layers.find((layer) => layer.id === selectedId)
  const group = layers.filter((layer) => groupIds.includes(layer.id))
  useEffect(() => {
    if (!selected) setPropSheet(null)
  }, [!!selected])
  const moveGroup = (dx: number, dy: number) =>
    change({
      ...design,
      [side]: layers.map((layer) =>
        groupIds.includes(layer.id)
          ? {
              ...layer,
              x: mm(
                Math.max(
                  -design.widthMm,
                  Math.min(design.widthMm * 2, layer.x + dx)
                )
              ),
              y: mm(
                Math.max(
                  -design.heightMm,
                  Math.min(design.heightMm * 2, layer.y + dy)
                )
              ),
            }
          : layer
      ),
    })
  const removeGroup = () => {
    change({
      ...design,
      [side]: layers.filter(
        (layer) =>
          !groupIds.includes(layer.id) ||
          (mode === "customer" && !actions.canEdit(layer))
      ),
    })
    setGroupIds([])
  }
  const spec = PRINT_SPECS[design.kind]
  const selectedImage = !!selected?.image
  const selectedOverPrintArea =
    !!selectedImage &&
    (selected.x < 0 ||
      selected.y < 0 ||
      selected.x + selected.width > design.widthMm ||
      selected.y + selected.height > design.heightMm)
  const selectedLowDpi =
    !!selected?.image && layerImageDpi(design.kind, selected) < spec.minImageDpi
  const selectedPrintWarning = selectedOverPrintArea || selectedLowDpi

  const [photoEditId, setPhotoEditId] = useState<string | null>(null)
  const [cropId, setCropId] = useState<string | null>(null)

  // ✕(취소)로 자르기 전 모습으로 되돌리려고, 자르기를 시작할 때의 자리·크기·자른 범위를 둔다
  const [cropBefore, setCropBefore] = useState<Pick<
    Layer,
    "x" | "y" | "width" | "height" | "crop"
  > | null>(null)
  const [showOverflow, setShowOverflow] = useState(true)
  useEffect(() => {
    if (cropId && cropId !== selectedId) setCropId(null)
  }, [selectedId, cropId])
  useEffect(() => {
    if (!cropId) return
    const finish = (event: KeyboardEvent) => {
      if (event.key === "Enter") setCropId(null)
    }
    window.addEventListener("keydown", finish)
    return () => window.removeEventListener("keydown", finish)
  }, [cropId])
  const startCrop = () => {
    if (!selected || selected.type !== "image" || !selected.image) return
    if (selected.rotation)
      return setMessage("회전을 0°로 되돌린 뒤 자를 수 있습니다.")
    setCropBefore({
      x: selected.x,
      y: selected.y,
      width: selected.width,
      height: selected.height,
      crop: selected.crop,
    })
    setCropId(selected.id)
  }
  const cancelCrop = () => {
    if (cropId && cropBefore)
      change(updateLayer(design, side, cropId, cropBefore))
    setCropId(null)
  }
  const resetCrop = () => {
    if (!selected?.crop) return
    const { crop } = selected
    const width = selected.width / crop.w
    const height = selected.height / crop.h
    change(
      updateLayer(design, side, selected.id, {
        x: mm(selected.x - crop.x * width),
        y: mm(selected.y - crop.y * height),
        width: mm(width),
        height: mm(height),
        crop: { x: 0, y: 0, w: 1, h: 1 },
      })
    )
  }
  // 그룹으로 묶은 레이어는 같은 groupId 를 갖고, 하나를 누르면 함께 선택·이동·크기 조절된다
  const mergedGroup =
    group.length > 1 &&
    !!group[0].groupId &&
    group.every((layer) => layer.groupId === group[0].groupId)
  // 묶은 레이어는 레이어 목록에서도 한 덩어리로 보이게, 맨 위 레이어 자리로 모은다
  const mergeGroup = () => {
    if (group.length < 2) return
    const groupId = crypto.randomUUID()
    const groupName = nextGroupName(layers)
    const top = Math.max(...group.map((layer) => layers.indexOf(layer)))
    const rest = layers.filter((layer) => !groupIds.includes(layer.id))
    const at = rest.filter((layer) => layers.indexOf(layer) < top).length
    change({
      ...design,
      [side]: [
        ...rest.slice(0, at),
        ...group.map((layer) => ({ ...layer, groupId, groupName })),
        ...rest.slice(at),
      ],
    })
    setMessage(
      `${group.length}개 요소를 "${groupName}"으로 묶었습니다. 하나를 누르면 함께 선택됩니다.`
    )
  }
  const splitGroup = () => {
    change({
      ...design,
      [side]: layers.map((layer) =>
        groupIds.includes(layer.id)
          ? { ...layer, groupId: undefined, groupName: undefined }
          : layer
      ),
    })
    setMessage("그룹을 풀었습니다.")
  }
  const selectLayers = (ids: string[]) => {
    if (ids.length === 1) return setSelectedId(ids[0])
    setSelectedId(null)
    setGroupIds(ids)
  }
  const cancelStrokeRef = useRef<() => void>(() => {})
  const canvas = useCanvasInteraction({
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
    onPinchStart: () => cancelStrokeRef.current(),
    onPaperClick: (onPaper) => {
      const picked = onPaper && !!sideBackground(design, side).backgroundImage
      setBackgroundSelected(picked)
      if (picked) {
        setTool("background")
        setPanelOpen(true)
      }
    },
  })
  const removeBackgroundImage = () => {
    const bg = sideBackground(design, side)
    if (!bg.backgroundImage) return
    change(withBackgroundImage(design, side))
    setBackgroundSelected(false)
    setMessage("배경 이미지를 지웠습니다. 되돌리려면 Ctrl+Z")
  }
  const auth = useAuthRetry(setMessage, mode)
  const signedIn = useSignedIn(initialSignedIn)
  const confirmState = useConfirmState()
  const storage = useTemplateStorage({
    confirm: confirmState.confirm,
    mode,
    productId,
    size,
    templateId,
    savedDesignId: savedId,
    resume,
    runAuthed: auth.runAuthed,
    design,
    setDesign,
    change: (loaded) => {
      setRemovedBack(null)
      change(loaded)
    },
    setSelectedId,
    setMessage,
    // 디자이너는 편집완료를 거치지 않고 저장·게시하므로 저장할 때 인쇄 검사를 보여준다. 저장은 막지 않는다
    onSaved: (stored) => {
      if (mode !== "designer") return
      const found = printIssues(stored)
      const warned = printWarnings(stored)
      if (!found.length && !warned.length) return
      if (found.length) setSafetyChecked(true)
      setWarnings(warned)
      setIssues(found.length ? found : warned)
    },
  })
  const actions = useLayerActions({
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
  })
  const pen = usePenTool({
    design,
    setDesign,
    change,
    commit,
    side,
    selected,
    editable: actions.editable,
    setSelectedId,
    svgRef: canvas.svgRef,
    handleSize: canvas.handleSize,
  })
  cancelStrokeRef.current = pen.cancelStroke

  useEffect(() => {
    if (
      photoEditId &&
      (selected?.id !== photoEditId ||
        !selected.image ||
        !actions.editable ||
        selected.visible === false ||
        pen.drawMode ||
        pen.pointEditId)
    ) {
      setPhotoEditId(null)
    }
  }, [photoEditId, selected, actions.editable, pen.drawMode, pen.pointEditId])

  useEffect(() => {
    if (!photoEditId) return

    const finish = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return

      event.preventDefault()
      event.stopImmediatePropagation()
      setPhotoEditId(null)
    }

    window.addEventListener("keydown", finish, true)

    return () => window.removeEventListener("keydown", finish, true)
  }, [photoEditId])

  const startPhotoEdit = () => {
    if (
      !selected?.image ||
      !actions.editable ||
      (selected.type !== "frame" && !SHAPE_TEXT_TYPES.has(selected.type))
    )
      return

    pen.stopDrawing()
    pen.finishPointEdit()
    setCropId(null)
    setMoveMode(false)
    setPhotoEditId(selected.id)
  }

  const flipSelected = (axis: "x" | "y") =>
    actions.flipLayers(
      group.length > 1 ? group : selected ? [selected] : [],
      axis
    )
  const images = useImageTools({
    mode,
    design,
    side,
    layers,
    selected,
    change,
    patch: actions.patch,
    setSelectedId,
    setMessage,
  })
  const exporter = useTemplateExport({
    design,
    productId,
    side,
    preview,
    previewSide,
    svgRef: canvas.svgRef,
    setMessage,
    mode,
  })
  // 흐린 사진 경고를 보고 그대로 진행했는지. 고객 주문에만 남기고 그 뒤 사진을 고쳤으면 지운다
  const [lowResAccepted, setLowResAccepted] = useState(false)
  const order = useDesignOrder({
    design,
    productId,
    variantId,
    templateId,
    lowResAccepted:
      mode === "customer" &&
      lowResAccepted &&
      printWarnings(design, { customer: true }).length > 0,
    flushDraft: storage.flushDraft,
    runAuthed: auth.runAuthed,
  })
  // 막는 문제(빈 문구·안전영역 등)는 고쳐야 넘어가고, 해상도만 낮으면 확인 후 그대로 진행할 수 있다
  const [warnings, setWarnings] = useState<string[]>([])
  const [edgeWarnings, setEdgeWarnings] = useState<string[]>([])
  const [fontWarning, setFontWarning] = useState(false)
  const openPreview = () => {
    setIssues([])
    setWarnings([])
    setEdgeWarnings([])
    setFontWarning(false)
    setPreviewSide(side)
    setPreview(true)
  }
  const proceedAnyway = () => {
    setLowResAccepted(warnings.length > 0)
    openPreview()
  }
  const closeIssues = () => {
    setIssues([])
    setEdgeWarnings([])
    setFontWarning(false)
  }
  const complete = () => {
    const customer = mode === "customer"
    const found = printIssues(design, { customer })
    const warned = printWarnings(design, { customer })
    // 흰 띠는 고객에게만 막지 않고 알린다
    const edge = customer ? bleedGaps(design, { customer }) : []
    const fontFailed =
      customer && (hasFailedFont(design.front) || hasFailedFont(design.back))
    setWarnings(warned)
    setEdgeWarnings(edge)
    setFontWarning(fontFailed)
    if (found.length) {
      setSafetyChecked(true)

      return setIssues(found)
    }

    if (warned.length) return setIssues(warned)

    if (edge.length || fontFailed) return
    setLowResAccepted(false)
    openPreview()
  }
  useEffect(() => {
    if (compact) return

    const kind = selected?.type
    if (kind !== "qr" && kind !== "text") return
    // 레이어 패널에서 고를 때는 패널을 그대로 둔다. 바꾸면 이름 바꾸기·순서 끌기를 못 한다
    setTool((current) => (current === "layers" ? current : kind))
    setPanelOpen(true)
  }, [selectedId, selected?.type])
  useEditorShortcuts({
    confirming: confirmState.message !== null,
    preview,
    textDialog,
    issues,
    edgeWarnings: fontWarning ? [...edgeWarnings, "font"] : edgeWarnings,
    saveDialog: storage.saveDialog,
    loadDialog: storage.loadDialog,
    selected,
    copied: actions.copied,
    hasGroup: group.length > 1,
    editable: backgroundSelected || group.length > 1 || actions.editable,
    setSelectedId,
    setPreview,
    setTextDialog,
    setHelpOpen,
    closeIssues,
    setSaveDialog: storage.setSaveDialog,
    setLoadDialog: storage.setLoadDialog,
    undo,
    redo,
    copySelected: actions.copySelected,
    pasteCopied: actions.pasteCopied,
    cutSelected: actions.cutSelected,
    removeSelected: backgroundSelected
      ? removeBackgroundImage
      : group.length > 1
        ? removeGroup
        : actions.removeSelected,
    nudgeSelected: (dx, dy) => {
      // 화면 1px 은 작은 규격에서 0.1mm 도 안 돼 움직이지 않는 것처럼 보인다
      const px = Math.max(1 / (canvas.canvasFit * canvas.zoom), 0.5)
      if (group.length > 1) return moveGroup(dx * px, dy * px)
      if (!selected) return
      const clamp = (value: number, size: number) =>
        mm(Math.max(-size, Math.min(size * 2, value)))
      actions.patch(selected.id, {
        x: clamp(selected.x + dx * px, design.widthMm),
        y: clamp(selected.y + dy * px, design.heightMm),
      })
    },
    flipSelected,
    togglePen: pen.togglePen,
    togglePencil: pen.togglePencil,
    mergedGroup,
    mergeGroup,
    splitGroup,
    setOrder: actions.setOrder,
    duplicateSelected: actions.duplicateSelected,
    toggleLock: () =>
      selected &&
      (mode === "designer" || selected.editable !== false) &&
      actions.patch(selected.id, { locked: !selected.locked }),
    selectAll: () =>
      selectLayers(
        layers
          .filter(
            (layer) =>
              layer.visible !== false &&
              !layer.locked &&
              !(mode === "customer" && layer.editable === false)
          )
          .map((layer) => layer.id)
      ),
    canSave: true,
    save: storage.save,
    saveNamed: storage.saveNamed,
  })

  return {
    compact,
    // 되돌리기로 고른 요소가 사라지면 시트만 남지 않게 한다
    propSheet: selected ? propSheet : null,
    setPropSheet,
    pinnedId,
    setPinnedId,
    layerInspect,
    setLayerInspect,
    productId,
    mode,
    variantId,
    choice,
    size,
    design,
    change,
    history,
    future,
    undo,
    redo,
    startGesture,
    endGesture,
    side,
    setSide,
    hasBack,
    removedBack,
    removeBack,
    restoreBack,
    selectedId,
    setSelectedId,
    backgroundSelected,
    setBackgroundSelected,
    removeBackgroundImage,
    group,
    removeGroup,
    guideMenuOpen,
    setGuideMenuOpen,
    noticeOpen,
    setNoticeOpen,
    showRuler,
    setShowRuler,
    showCutline,
    setShowCutline,
    showSafety,
    setShowSafety,
    message,
    toastId: toast.id,
    toastRetry: toast.retry,
    dismissMessage,
    setMessage,
    tool,
    setTool,
    panelOpen,
    setPanelOpen,
    textDialog,
    setTextDialog,
    issues,
    setIssues,
    closeIssues,
    safetyChecked,
    showUnsafe: mode === "customer" || safetyChecked,
    helpOpen,
    setHelpOpen,
    helpTab,
    setHelpTab,
    moveMode,
    setMoveMode,
    previewSide,
    setPreviewSide,
    preview,
    setPreview,
    layers,
    selected,
    spec,
    selectedLowDpi,
    selectedPrintWarning,
    complete,
    warnings,
    edgeWarnings,
    fontWarning,
    setEdgeWarnings,
    openPreview,
    proceedAnyway,
    photoEditId,
    setPhotoEditId,
    startPhotoEdit,
    cropId,
    setCropId,
    cancelCrop,
    startCrop,
    resetCrop,
    mergedGroup,
    mergeGroup,
    splitGroup,
    groupIds,
    selectLayers,
    showOverflow,
    setShowOverflow,
    ...storage,
    confirm: confirmState.confirm,
    confirmState,
    ...canvas,
    ...actions,
    ...images,
    ...pen,
    ...exporter,
    ...order,
    ...auth,
    signedIn,
  }
}

export type AlmondEditor = ReturnType<typeof useAlmondEditor>
