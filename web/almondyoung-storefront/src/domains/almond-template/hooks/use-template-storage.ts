import { useEffect, useRef, useState, useTransition } from "react"
import { useTranslations } from "next-intl"
import {
  deleteAlmondTemplate,
  getAdminAlmondTemplate,
  getAlmondTemplate,
  getMyUserId,
  listAdminAlmondTemplates,
  listAlmondTemplates,
  updateAlmondTemplateStatus,
  upsertAlmondTemplate,
} from "@/lib/api/ugc/almond-templates"
import {
  deleteMyAlmondSavedDesign,
  getMyAlmondSavedDesign,
  listMyAlmondSavedDesigns,
  upsertMyAlmondSavedDesign,
} from "@/lib/api/ugc/almond-saved-designs"
import type {
  AdminAlmondTemplateSummary,
  AlmondSavedDesignSummary,
} from "@/lib/types/ui/almond-template"
import { uploadFile } from "@/lib/api/file/upload"
import {
  placeholderThumbnail,
  rasterThumbnail,
  uploadDesignImages,
} from "../lib/design-images"
import {
  bleedGaps,
  hasProduct,
  parseDesign,
  printIssues,
  printWarnings,
  withLowResAccepted,
  type Design,
} from "../lib/document"
import type { PublishedTemplate } from "../lib/gallery-filter"
import {
  clearDraft,
  draftAction,
  readDraft,
  writeDraft,
  type Draft,
} from "../lib/draft-store"
import { printSvg } from "../components/print-svg"
import { fitTextBoxes } from "../components/graphic"
import { PRINT_PRODUCTS } from "../lib/catalog"
import {
  CUSTOMER_SAVE_AS_FAILURE,
  CUSTOMER_SAVE_FAILURE,
} from "../lib/edit-link"
import type { Confirm } from "./use-confirm"
import { useLeaveWarning } from "./use-leave-warning"
import type { ToastOptions } from "./use-toast-state"
import {
  isUnauthorized,
  reportFailure,
  reportThumbnailFallback,
  retryTransient,
  withFailureContext,
} from "./use-auth-retry"

export type EditorMode = "customer" | "designer"
export type SavedItem = AlmondSavedDesignSummary &
  Partial<Pick<AdminAlmondTemplateSummary, "status" | "createdBy">>
export type { PublishedTemplate }

type Params = {
  confirm: Confirm
  mode: EditorMode
  productId: string
  size: string
  templateId: string
  savedDesignId?: string
  resume?: boolean
  design: Design
  setDesign: (design: Design) => void
  change: (design: Design) => void
  setSelectedId: (id: string | null) => void
  setMessage: (message: string, options?: ToastOptions) => void
  runAuthed: (task: () => Promise<void>, failure: string) => Promise<void>
  onSaved?: (design: Design) => void
}

// 다른 상품·규격의 디자인은 다시 불러와도 그대로라 덮개 대신 안내로 알린다
class RouteMismatchError extends Error {}

function saveTarget(design: Design) {
  return `${design.productId}:${design.widthMm}x${design.heightMm}:${(design.title ?? "").trim()}`
}

export function useTemplateStorage({
  confirm,
  mode,
  productId,
  size,
  templateId,
  savedDesignId = "",
  resume = false,
  design,
  setDesign,
  change,
  setSelectedId,
  setMessage,
  runAuthed,
  onSaved,
}: Params) {
  const [saveDialog, setSaveDialog] = useState(false)
  const [loadDialog, setLoadDialog] = useState(false)
  const [saveName, setSaveName] = useState("")
  const [saved, setSaved] = useState<{ id: string; target: string } | null>(
    null
  )
  const savedId = saved?.target === saveTarget(design) ? saved.id : null
  const [clean, setClean] = useState<Design | null>(design)
  const dirty = design !== clean
  const saving = useRef(false)
  const ownerChecked = useRef<string | null>(null)
  const latest = useRef(design)
  const importToken = useRef(0)
  latest.current = design
  const [savedItems, setSavedItems] = useState<SavedItem[]>([])
  const [publishedTemplates, setPublishedTemplates] = useState<
    PublishedTemplate[]
  >([])
  const [storagePending, startTransition] = useTransition()
  const inputRef = useRef<HTMLInputElement>(null)
  const key = `${mode}:${productId}:${size}:${templateId}:${savedDesignId}`
  const t = useTranslations("almondEditor")
  const [resumeOffer, setResumeOffer] = useState<Draft | null>(null)
  const [draftReady, setDraftReady] = useState(false)
  const [autoSave, setAutoSave] = useState<"save" | "saveAs" | null>(null)
  // 처음 불러오기가 끝나고 이어서 하기를 묻는 중이 아닐 때만 임시본을 쓴다. 묻는 동안 쓰면 남은 임시본을 덮는다
  const drafting = mode === "customer" && draftReady && !resumeOffer
  const draftState = useRef({ drafting, dirty, key })
  draftState.current = { drafting, dirty, key }
  // 임시본은 불러오기가 끝난 뒤에 펼치므로, 그때의 디자인을 되돌리기 기록에 남기려고 최신 change 를 쓴다
  const latestChange = useRef(change)
  latestChange.current = change
  // 로그인 뒤 저장한 디자인 불러오기가 다시 돌아도, 이미 펼친 임시본을 덮지 않는다
  const draftApplied = useRef(false)
  const draftKey = useRef<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const forRoute = (value: unknown) => {
    const loaded = parseDesign(value)
    if (productId && loaded.productId !== productId)
      throw new RouteMismatchError("다른 상품의 디자인은 불러올 수 없습니다.")
    if (size && `${loaded.widthMm}x${loaded.heightMm}` !== size)
      throw new RouteMismatchError("선택한 상품 규격과 디자인 크기가 다릅니다.")
    return loaded
  }
  const serverTask = (task: () => Promise<void>, failure: string) =>
    startTransition(() => runAuthed(task, failure))
  const designer = mode === "designer"
  const remote: {
    list: () => Promise<SavedItem[]>
    get: (id: string) => Promise<{ design: unknown }>
    upsert: (dto: {
      id?: string
      design: Design
      thumbnailSvg: string
    }) => Promise<
      { id: string; status?: string } | { conflict: true } | { invalid: string }
    >
    remove: (id: string) => Promise<void>
  } = designer
    ? {
        list: listAdminAlmondTemplates,
        get: getAdminAlmondTemplate,
        // 게시 페이지가 검사 단계에서 이 결과를 읽는다. 글자 크기는 브라우저 글꼴로 재야 해서 여기서 계산해 보낸다
        upsert: (dto: { id?: string; design: Design; thumbnailSvg: string }) =>
          upsertAlmondTemplate({
            ...dto,
            status: "draft",
            printCheck: {
              issues: printIssues(dto.design),
              warnings: [
                ...printWarnings(dto.design),
                ...bleedGaps(dto.design),
              ],
            },
          }),
        remove: deleteAlmondTemplate,
      }
    : {
        list: () => listMyAlmondSavedDesigns(productId, size),
        get: getMyAlmondSavedDesign,
        upsert: upsertMyAlmondSavedDesign,
        remove: deleteMyAlmondSavedDesign,
      }

  useEffect(() => {
    let cancelled = false
    let failed = false
    const loads: Promise<unknown>[] = []
    const fail = (error: unknown) => {
      if (cancelled) return

      if (error instanceof RouteMismatchError) {
        setMessage(error.message, { sticky: true })
        return
      }

      failed = true
      setLoadFailed(true)
    }
    // 다시 불러오기에서는 이미 펼친 임시본을 지키고, 화면이 바뀔 때만 처음부터 본다
    if (draftKey.current !== key) {
      draftKey.current = key
      draftApplied.current = false
    }
    setLoadFailed(false)
    setDraftReady(false)
    setResumeOffer(null)
    setSaved(
      mode === "designer" && templateId
        ? { id: templateId, target: saveTarget(design) }
        : null
    )
    setPublishedTemplates([])
    if (mode === "customer" && savedDesignId)
      loads.push(
        new Promise<void>((resolve) =>
          serverTask(async () => {
            try {
              const loaded = forRoute(
                (await getMyAlmondSavedDesign(savedDesignId)).design
              )
              if (cancelled) return

              setSaved({ id: savedDesignId, target: saveTarget(loaded) })
              if (draftApplied.current) return

              setDesign(loaded)
              setClean(loaded)
            } catch (error) {
              // 인증 실패는 로그인 흐름이 다시 불러오므로 그대로 던진다
              if (isUnauthorized(error)) throw error

              reportFailure(error, "saved_design_load")
              fail(error)
            } finally {
              resolve()
            }
          }, "저장한 디자인을 불러오지 못했습니다.")
        )
      )
    if (mode === "customer" && productId) {
      const fileSize = size || `${design.widthMm}x${design.heightMm}`
      const published = listAlmondTemplates()
        .then(async (data) => {
          if (cancelled) return
          const items = data.filter(
            (item) => item.productId === productId && item.size === fileSize
          )
          setPublishedTemplates(items)
          if (!templateId) return
          if (!items.length) {
            setMessage(t("customer.blankStart"))
            return
          }
          if (templateId && !items.some((item) => item.id === templateId)) {
            setMessage("선택한 시안을 찾을 수 없습니다.")
            return
          }
          const chosen =
            items.find((item) => item.id === templateId) ?? items[0]
          const loaded = forRoute((await getAlmondTemplate(chosen.id)).design)
          if (cancelled || draftApplied.current) return

          setDesign(loaded)
          setClean(loaded)
        })
        .catch((error: unknown) => {
          if (cancelled) return

          // 시안을 고르지 않았으면 목록은 옆 패널만 채우므로 덮개 대신 안내만 한다
          if (templateId || error instanceof RouteMismatchError) fail(error)
          else setMessage("공개 시안을 불러오지 못했습니다.")
        })
      // 시안을 고르지 않았으면 목록만 채우고 디자인은 바꾸지 않으므로 기다리지 않는다
      if (templateId) loads.push(published)
    }
    // 서버에서 불러온 디자인이 임시본을 덮지 않게, 불러오기가 끝난 뒤에 임시본을 본다
    if (mode === "customer")
      void Promise.all(loads).then(async () => {
        // 못 불러왔으면 임시본은 다시 불러오기 뒤에 본다
        if (cancelled || failed) return

        if (draftApplied.current) {
          setDraftReady(true)
          return
        }

        const draft = await readDraft(key)
        if (cancelled) return

        // 뒤로 가기로 옛 화면이 복원되면 prop 은 낡을 수 있어 주소의 resume 도 함께 본다
        const resuming =
          resume ||
          new URLSearchParams(window.location.search).get("resume") === "1"
        const action = draftAction(draft, resuming)
        // 로그인하고 돌아온 주소의 after 는 한 번만 쓰도록 읽자마자 뗀다
        const after = new URLSearchParams(window.location.search).get("after")

        if (after) {
          const cleaned = new URL(window.location.href)
          cleaned.searchParams.delete("after")
          window.history.replaceState(
            window.history.state,
            "",
            cleaned.pathname + cleaned.search + cleaned.hash
          )
        }

        if (draft && action !== "none") {
          try {
            const restored = forRoute(draft.design)
            if (action === "restore") {
              draftApplied.current = true
              latestChange.current(restored)
              setMessage(t("resume.restored"))
              if (after === "save" || after === "saveAs") setAutoSave(after)
              else if (after) setMessage(t("auth.returned"))
              // 새로고침하면 다시 묻도록 주소의 resume 을 뗀다
              const url = new URL(window.location.href)
              url.searchParams.delete("resume")
              window.history.replaceState(
                window.history.state,
                "",
                url.pathname + url.search + url.hash
              )
            } else {
              setResumeOffer({ ...draft, design: restored })
            }
          } catch {
            void clearDraft(key)
            if (after) setMessage(t("auth.notRestored"))
          }
        } else if (after) {
          // 로그인하는 사이 임시본이 사라졌으면 작업이 되살아나지 않았다고 알린다
          setMessage(t("auth.notRestored"))
        }

        setDraftReady(true)
      })

    return () => {
      cancelled = true
    }
  }, [key, loadAttempt])
  const retryLoad = () => {
    setLoadFailed(false)
    setLoadAttempt((attempt) => attempt + 1)
  }
  useLeaveWarning(dirty)
  useEffect(() => {
    if (!drafting || !dirty) return

    const timer = setTimeout(() => void writeDraft(key, design), 2000)

    return () => clearTimeout(timer)
  }, [design, dirty, drafting, key])
  const flushDraft = async ({ force = false }: { force?: boolean } = {}) => {
    const current = draftState.current
    // 강제로 쓰라고 했는데 아직 불러오는 중이면 아무것도 쓰지 못한 것이다
    if (!current.drafting && force) return false
    // 쓸 것이 없으면 이미 남은 임시본이 최신이므로 성공으로 본다
    if (!current.drafting || !(current.dirty || force)) return true

    return writeDraft(current.key, latest.current)
  }
  useEffect(() => {
    const onPageHide = () => void flushDraft()
    window.addEventListener("pagehide", onPageHide)

    return () => window.removeEventListener("pagehide", onPageHide)
  }, [])
  const acceptResume = () => {
    if (!resumeOffer) return

    draftApplied.current = true
    change(resumeOffer.design)
    setResumeOffer(null)
  }
  const declineResume = () => {
    void clearDraft(key)
    setResumeOffer(null)
  }
  const loadPublished = async (item: PublishedTemplate) => {
    try {
      const loaded = forRoute((await getAlmondTemplate(item.id)).design)
      change(loaded)
      setClean(loaded)
      setSelectedId(null)
      setMessage(`「${item.title}」 시안을 불러왔습니다.`)
    } catch {
      setMessage("공개 시안을 불러오지 못했습니다.", { sticky: true })
    }
  }
  const matchesRoute = (item: SavedItem) =>
    (!productId || item.productId === productId) &&
    (!size || item.size === size)
  const SAVE_FAILURE =
    mode === "designer"
      ? "저장하지 못했습니다. 잠시 후 다시 시도해 주세요. 계속 안 되면 저장 창의 JSON 받기로 작업을 내려받아 두세요."
      : CUSTOMER_SAVE_FAILURE
  // 썸네일은 목록 카드용이다. 어떤 이유로 못 그려도(글꼴·사진·배포 직후 모듈 로딩) 바탕 카드로 대신하고 저장은 계속한다
  const thumbnailOf = async (named: Design, stored: Design) => {
    try {
      const markup = await printSvg(
        {
          ...named,
          front: named.front.filter((layer) => layer.visible !== false),
        },
        "front",
        0
      )
      return await rasterThumbnail(markup, stored.imagePreviews ?? {})
    } catch (error) {
      reportThumbnailFallback(error)
      return placeholderThumbnail(
        named.widthMm,
        named.heightMm,
        named.background
      )
    }
  }
  const persist = async (named: Design, before: Design, id?: string) => {
    const step = async <T>(
      stage: string,
      run: () => Promise<T>,
      context: () => Record<string, unknown> = () => ({})
    ) => {
      try {
        return await run()
      } catch (error) {
        throw withFailureContext(error, { stage, mode, ...context() })
      }
    }
    // 서버·기기 시계가 조금 달라도 방금 것을 찾도록 여유를 둔다
    const startedAt = Date.now() - 5 * 60 * 1000
    const stored = await step("upload-images", () =>
      uploadDesignImages(
        named,
        (formData) => retryTransient(() => uploadFile(formData)),
        { backfill: true }
      )
    )
    const thumbnailSvg = await thumbnailOf(named, stored)
    const upsert = () =>
      remote.upsert({
        id,
        design: withLowResAccepted(stored, false),
        thumbnailSvg,
      })
    // 응답만 잃고 서버엔 만들어졌을 수 있으니, 다시 보내기 전에 방금 저장된 것이 있는지 본다
    const justSaved = async () =>
      id
        ? null
        : ((await remote.list().catch(() => [])).find(
            (item) =>
              item.productId === stored.productId &&
              item.size === `${stored.widthMm}x${stored.heightMm}` &&
              item.title === stored.title &&
              Date.parse(item.updatedAt) >= startedAt
          ) ?? null)
    const result = await step(
      "upsert",
      () =>
        retryTransient(async () => {
          try {
            return await upsert()
          } catch (error) {
            const saved = await justSaved()
            if (saved) return saved
            throw error
          }
        }),
      () => ({
        designLength: JSON.stringify(stored).length,
        thumbnailLength: thumbnailSvg.length,
      })
    )
    if ("invalid" in result) {
      setMessage(result.invalid)
      return
    }
    if ("conflict" in result) {
      setMessage(
        designer
          ? `「${named.title}」 이름의 시안이 이미 있습니다. 다른 이름으로 저장해 주세요.`
          : "디자인은 50개까지 보관할 수 있습니다. 불러오기에서 안 쓰는 디자인을 지운 뒤 저장해 주세요."
      )
      return
    }
    setClean(
      latest.current === before ? stored : named === before ? before : null
    )
    setDesign(
      latest.current === before
        ? stored
        : {
            ...latest.current,
            title:
              latest.current.title === before.title
                ? stored.title
                : latest.current.title,
          }
    )
    setSaved({ id: result.id, target: saveTarget(stored) })
    ownerChecked.current = result.id
    // 저장하는 사이 고친 내용은 임시본에 있으니, 저장한 것이 최신일 때만 지운다
    if (!designer && latest.current === before) void clearDraft(key)
    setSaveDialog(false)
    onSaved?.(stored)
    setMessage(
      "status" in result && result.status === "published"
        ? "저장되었습니다. 게시 중인 시안이라 고객 화면에 바로 반영됩니다."
        : designer
          ? "저장되었습니다."
          : "내 디자인에 저장했습니다. 불러오기에서 다시 열 수 있습니다."
    )
  }
  const checked = (named: Design) => {
    try {
      parseDesign(named)
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "시안을 저장할 수 없습니다."
      )
      return false
    }
    if (!named.front.length && !named.back.length) {
      setMessage("빈 시안은 저장할 수 없습니다.")
      return false
    }
    return true
  }
  const openSaveDialog = (name: string) => {
    if (!hasProduct(design)) {
      setMessage("왼쪽 규격 메뉴에서 작업 상품을 먼저 선택해 주세요.")
      return
    }

    setSaveName(name)
    setSaveDialog(true)
  }
  const defaultName = () =>
    design.title || PRINT_PRODUCTS[design.productId]?.title || "내 시안"
  const saveOnce = (task: () => Promise<void>, failure = SAVE_FAILURE) =>
    serverTask(async () => {
      if (saving.current) return
      saving.current = true
      try {
        await task()
      } finally {
        saving.current = false
      }
    }, failure)
  const save = () => {
    if (!savedId) return openSaveDialog(defaultName())
    const before = design
    if (!checked(before)) return
    saveOnce(async () => {
      if (designer && ownerChecked.current !== savedId) {
        const [item, me] = await retryTransient(() =>
          Promise.all([getAdminAlmondTemplate(savedId), getMyUserId()])
        )
        const notice =
          item.status === "published" ? t("confirm.publishedNotice") : ""
        if (
          item.createdBy !== me &&
          !(await confirm(t("confirm.otherOwner", { notice })))
        )
          return saveAs()
        ownerChecked.current = savedId
      }
      await persist(before, before, savedId)
    })
  }
  const saveAs = () => openSaveDialog(`${defaultName()} (사본)`)
  const saveNamed = () => saveWithName(saveName)

  // 로그인하고 돌아오면 덮어쓰기 저장만 다시 한다. 새 시안·새 이름 저장은 저장 창을 다시 열어 고객이 이름을 정한다
  useEffect(() => {
    if (!autoSave) return

    setAutoSave(null)
    // 저장한 적 없는 시안은 save() 가 처음 저장처럼 기본 이름으로 저장 창을 연다
    if (autoSave === "saveAs" && savedId) saveAs()
    else save()
  }, [autoSave])

  function saveWithName(rawName: string) {
    const name = rawName.trim().slice(0, 50)
    if (!name) return setMessage("시안 이름을 입력하세요.")
    const before = design
    const named = { ...before, title: name }
    if (!checked(named)) return
    const fileSize = `${named.widthMm}x${named.heightMm}`
    saveOnce(
      async () => {
        // 같은 이름 확인은 덮어쓰기 안내용이다. 목록을 못 받아도 저장은 하고, 이름이 겹치면 서버가 알려 준다
        const same = (await remote.list().catch(() => [])).find(
          (item) =>
            item.productId === named.productId &&
            item.size === fileSize &&
            item.title === name
        )
        if (same) {
          const notice =
            same.status === "published" ? t("confirm.publishedNotice") : ""
          if (
            !(await confirm(
              t(
                designer
                  ? "confirm.overwriteDesigner"
                  : "confirm.overwriteCustomer",
                { name, notice }
              )
            ))
          )
            return
        }
        await persist(named, before, same?.id)
      },
      designer ? SAVE_FAILURE : CUSTOMER_SAVE_AS_FAILURE
    )
  }
  const refreshSaved = () =>
    serverTask(async () => {
      setSavedItems((await remote.list()).filter(matchesRoute))
    }, "저장된 시안 목록을 불러오지 못했습니다.")
  const openLoad = () => {
    setLoadDialog(true)
    refreshSaved()
  }
  const loadNamed = (item: SavedItem) =>
    serverTask(async () => {
      const loaded = forRoute((await remote.get(item.id)).design)
      change(loaded)
      setClean(loaded)
      setSaved({ id: item.id, target: saveTarget(loaded) })
      setSelectedId(null)
      setLoadDialog(false)
      setMessage(`「${item.title}」 시안을 불러왔습니다.`)
    }, "시안을 불러오지 못했습니다.")
  const deleteNamed = (item: SavedItem) =>
    serverTask(async () => {
      await remote.remove(item.id)
      if (item.id === saved?.id) setSaved(null)
      setSavedItems((items) => items.filter((saved) => saved.id !== item.id))
    }, "시안을 삭제하지 못했습니다.")
  const togglePublished = (item: SavedItem) =>
    serverTask(async () => {
      const updated = await updateAlmondTemplateStatus(
        item.id,
        item.status === "published" ? "draft" : "published"
      )
      setSavedItems((items) =>
        items.map((saved) => (saved.id === item.id ? updated : saved))
      )
    }, "게시 상태를 바꾸지 못했습니다.")
  const importJson = async (file: File) => {
    if (file.size > 10_000_000)
      return setMessage("10MB 이하 JSON만 불러올 수 있습니다.")
    const token = ++importToken.current
    const before = latest.current
    try {
      const loaded = await fitTextBoxes(forRoute(JSON.parse(await file.text())))
      // 글꼴을 받는 동안 다른 파일을 골랐거나 편집했으면 그 상태를 덮지 않는다
      if (token !== importToken.current) return
      if (latest.current !== before)
        return setMessage(
          "불러오는 동안 디자인이 바뀌어 불러오기를 멈췄습니다."
        )

      change(withLowResAccepted(loaded, false))
      setSelectedId(null)
      setLoadDialog(false)
      setMessage("디자인을 불러왔습니다.")
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "불러오기에 실패했습니다."
      )
    }
  }

  return {
    inputRef,
    publishedTemplates,
    loadPublished,
    saveDialog,
    setSaveDialog,
    loadDialog,
    setLoadDialog,
    saveName,
    setSaveName,
    savedItems,
    savedId,
    dirty,
    save,
    saveAs,
    saveNamed,
    openLoad,
    refreshSaved,
    loadNamed,
    deleteNamed,
    togglePublished,
    storagePending,
    importJson,
    resumeOffer,
    acceptResume,
    declineResume,
    flushDraft,
    loadFailed,
    retryLoad,
  }
}
