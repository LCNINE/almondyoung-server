// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import {
  getAdminAlmondTemplate,
  getAlmondTemplate,
  getMyUserId,
  listAdminAlmondTemplates,
  listAlmondTemplates,
  upsertAlmondTemplate,
} from "@/lib/api/ugc/almond-templates"
import {
  getMyAlmondSavedDesign,
  listMyAlmondSavedDesigns,
  upsertMyAlmondSavedDesign,
} from "@/lib/api/ugc/almond-saved-designs"
import { clearDraft, readDraft, writeDraft } from "../lib/draft-store"
import { newDesign, type Design } from "../lib/document"
import { useDesignHistory } from "./use-design-history"
import { useTemplateStorage, type EditorMode } from "./use-template-storage"

vi.mock("@/lib/api/ugc/almond-templates", () => ({
  deleteAlmondTemplate: vi.fn(),
  getAdminAlmondTemplate: vi.fn(),
  getAlmondTemplate: vi.fn(),
  getMyUserId: vi.fn(),
  listAdminAlmondTemplates: vi.fn(),
  listAlmondTemplates: vi.fn(),
  updateAlmondTemplateStatus: vi.fn(),
  upsertAlmondTemplate: vi.fn(),
}))
vi.mock("@/lib/api/ugc/almond-saved-designs", () => ({
  deleteMyAlmondSavedDesign: vi.fn(),
  getMyAlmondSavedDesign: vi.fn(),
  listMyAlmondSavedDesigns: vi.fn(),
  upsertMyAlmondSavedDesign: vi.fn(),
}))
vi.mock("@/lib/api/file/upload", () => ({ uploadFile: vi.fn() }))
vi.mock("../lib/draft-store", async (original) => ({
  ...(await original<typeof import("../lib/draft-store")>()),
  readDraft: vi.fn(),
  writeDraft: vi.fn(async () => undefined),
  clearDraft: vi.fn(async () => undefined),
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const PRODUCT = "00000000-0000-4000-8000-000000000001"
const base = newDesign("card", PRODUCT)
const SIZE = `${base.widthMm}x${base.heightMm}`
const template: Design = { ...base, background: "#000000" }
const drafted: Design = { ...base, background: "#ff0000" }

let root: Root
let host: HTMLDivElement
let storage: ReturnType<typeof useTemplateStorage>
let history: ReturnType<typeof useDesignHistory>
const change = vi.fn()
const setMessage = vi.fn()
const confirm = vi.fn(async (_message: string) => true)
let runAuthed: (task: () => Promise<void>, failure: string) => Promise<void>

function Harness({
  mode,
  templateId,
  savedDesignId,
  resume,
}: {
  mode: EditorMode
  templateId: string
  savedDesignId?: string
  resume?: boolean
}) {
  history = useDesignHistory(() => base)
  storage = useTemplateStorage({
    confirm,
    mode,
    productId: PRODUCT,
    size: SIZE,
    templateId,
    savedDesignId,
    resume,
    design: history.design,
    setDesign: history.setDesign,
    change: (design) => {
      change(design)
      history.change(design)
    },
    setSelectedId: vi.fn(),
    setMessage,
    runAuthed: (task, failure) => runAuthed(task, failure),
  })

  return null
}

const mount = async (props: Parameters<typeof Harness>[0]) => {
  await act(async () => root.render(createElement(Harness, props)))
}

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

let resolveTemplate: (value: { design: unknown }) => void

// 저장할 때 처음 불러오는 모듈이다. 가짜 시계는 실제 로딩을 기다리지 않으므로 미리 불러 둔다
beforeAll(async () => {
  await import("react-dom/server")
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  runAuthed = async (task) => task()
  vi.mocked(listAlmondTemplates).mockResolvedValue([
    { id: "t1", productId: PRODUCT, size: SIZE, title: "시안" },
  ] as Awaited<ReturnType<typeof listAlmondTemplates>>)
  vi.mocked(getAlmondTemplate).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveTemplate = resolve as typeof resolveTemplate
      }) as ReturnType<typeof getAlmondTemplate>
  )
  vi.mocked(readDraft).mockResolvedValue({ design: drafted, savedAt: 1 })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("useTemplateStorage 임시본", () => {
  it("시안을 다 불러오기 전에는 임시본을 쓰지도 읽지도 않는다", async () => {
    await mount({ mode: "customer", templateId: "t1" })
    await flush()

    await act(async () => history.change({ ...base, background: "#00ff00" }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })

    expect(readDraft).not.toHaveBeenCalled()
    expect(writeDraft).not.toHaveBeenCalled()
  })

  it("시안을 불러온 뒤 임시본이 있으면 이어서 할지 묻는다", async () => {
    await mount({ mode: "customer", templateId: "t1" })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    expect(readDraft).toHaveBeenCalledTimes(1)
    expect(storage.resumeOffer?.design).toEqual(drafted)
    expect(change).not.toHaveBeenCalled()
    expect(history.design).toEqual(template)
  })

  it("이어서 하기를 고르면 임시본을 편집 중인 상태로 펼친다", async () => {
    await mount({ mode: "customer", templateId: "t1" })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    await act(async () => storage.acceptResume())

    expect(change).toHaveBeenCalledWith(drafted)
    expect(storage.resumeOffer).toBeNull()
    expect(storage.dirty).toBe(true)
  })

  it("처음부터 하기를 고르면 임시본을 지운다", async () => {
    await mount({ mode: "customer", templateId: "t1" })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    await act(async () => storage.declineResume())

    expect(clearDraft).toHaveBeenCalledTimes(1)
    expect(storage.resumeOffer).toBeNull()
    expect(history.design).toEqual(template)
  })

  it("resume 이면 묻지 않고 임시본으로 바꾼다", async () => {
    await mount({ mode: "customer", templateId: "t1", resume: true })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    expect(change).toHaveBeenCalledWith(drafted)
    expect(storage.resumeOffer).toBeNull()
    expect(setMessage).toHaveBeenCalledWith("resume.restored")
    expect(history.history.at(-1)).toEqual(template)
  })

  it("prop 이 낡아 false 여도 주소에 resume=1 이 있으면 묻지 않고 바꾼다", async () => {
    window.history.replaceState(null, "", "/?resume=1")
    try {
      await mount({ mode: "customer", templateId: "t1", resume: false })
      await flush()
      await act(async () => resolveTemplate({ design: template }))
      await flush()

      expect(change).toHaveBeenCalledWith(drafted)
      expect(storage.resumeOffer).toBeNull()
    } finally {
      window.history.replaceState(null, "", "/")
    }
  })

  it("resume 으로 조용히 바꾼 뒤에는 주소에서 resume 을 뗀다", async () => {
    window.history.replaceState(null, "", "/p?a=1&resume=1")
    try {
      await mount({ mode: "customer", templateId: "t1", resume: true })
      await flush()
      await act(async () => resolveTemplate({ design: template }))
      await flush()

      expect(change).toHaveBeenCalledWith(drafted)
      expect(window.location.search).toBe("?a=1")
    } finally {
      window.history.replaceState(null, "", "/")
    }
  })

  describe("로그인하고 돌아온 뒤", () => {
    const layered: Design = {
      ...drafted,
      lowResAccepted: true,
      front: [
        {
          id: "l1",
          type: "rect",
          name: "상자",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fill: "#000000",
        },
      ],
    }

    const returned = async (
      after: string,
      { withDraft = true, savedId = "" } = {}
    ) => {
      vi.mocked(readDraft).mockResolvedValue(
        withDraft ? { design: layered, savedAt: 1 } : null
      )
      window.history.replaceState(null, "", `/p?a=1&resume=1&after=${after}`)
      vi.mocked(listMyAlmondSavedDesigns).mockResolvedValue([])
      vi.mocked(getMyAlmondSavedDesign).mockResolvedValue({
        design: template,
      } as unknown as Awaited<ReturnType<typeof getMyAlmondSavedDesign>>)
      vi.mocked(upsertMyAlmondSavedDesign).mockResolvedValue({
        id: savedId || "s1",
      } as Awaited<ReturnType<typeof upsertMyAlmondSavedDesign>>)
      await mount({
        mode: "customer",
        templateId: "t1",
        savedDesignId: savedId,
        resume: true,
      })
      await flush()
      await act(async () => resolveTemplate({ design: template }))
      for (let i = 0; i < 20; i++) await flush()
    }

    afterEach(() => window.history.replaceState(null, "", "/"))

    it("저장한 디자인에서 after=save 면 복원한 내용을 같은 id 로 한 번 덮어쓰고 주소에서 after 를 뗀다", async () => {
      await returned("save", { savedId: "s0" })

      expect(change).toHaveBeenCalledWith(layered)
      expect(upsertMyAlmondSavedDesign).toHaveBeenCalledTimes(1)
      expect(upsertMyAlmondSavedDesign).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "s0",
          design: expect.objectContaining({ front: layered.front }),
        })
      )
      expect(window.location.search).toBe("?a=1")
    })

    it("흐린 사진 표시가 있던 시안도 저장할 때는 표시를 싣지 않는다", async () => {
      await returned("save", { savedId: "s0" })

      const sent = vi.mocked(upsertMyAlmondSavedDesign).mock.calls[0][0]

      expect("lowResAccepted" in sent.design).toBe(false)
    })

    it("저장한 적 없는 디자인에서 after=save 면 저장하지 않고 저장 창을 연다", async () => {
      await returned("save")

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(storage.saveDialog).toBe(true)
    })

    it("after=saveAs 면 저장한 디자인이어도 덮어쓰지 않고 저장 창을 연다", async () => {
      await returned("saveAs", { savedId: "s0" })

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(storage.saveDialog).toBe(true)
    })

    it("복원이 끝나기 전에는 저장하지 않는다", async () => {
      window.history.replaceState(null, "", "/p?a=1&resume=1&after=save")
      await mount({ mode: "customer", templateId: "t1", resume: true })
      await flush()

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
    })

    it("after=order 면 자동으로 하지 않고 다시 눌러 달라고 안내한다", async () => {
      await returned("order")

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(setMessage).toHaveBeenCalledWith("auth.returned")
      expect(window.location.search).toBe("?a=1")
    })

    it("after=font 도 자동으로 하지 않고 안내한다", async () => {
      await returned("font")

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(setMessage).toHaveBeenCalledWith("auth.returned")
    })

    it("자동 저장이 로그인 때문에 또 막혀도 한 번만 시도한다", async () => {
      runAuthed = vi.fn(async () => undefined)
      await returned("save", { savedId: "s0" })

      expect(runAuthed).toHaveBeenCalledTimes(1)
    })

    it("저장한 적 없는 디자인에서 after=saveAs 면 사본 이름이 아니라 처음 저장처럼 기본 이름으로 연다", async () => {
      await returned("saveAs")

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(storage.saveDialog).toBe(true)
      expect(storage.saveName).not.toContain("(사본)")
    })

    it("임시본이 없으면 저장하지 않고 after 만 떼고 되살리지 못했다고 알린다", async () => {
      await returned("save", { withDraft: false })

      expect(setMessage).toHaveBeenCalledWith("auth.notRestored")

      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
      expect(window.location.search).toBe("?a=1&resume=1")
    })
  })

  describe("저장 뒤 임시본", () => {
    const withLayer: Design = {
      ...base,
      front: [
        {
          id: "l1",
          type: "rect",
          name: "상자",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fill: "#000000",
        },
      ],
    }

    const saveWith = async (editWhileSaving: boolean) => {
      let finish: (value: { id: string }) => void = () => undefined
      vi.mocked(listMyAlmondSavedDesigns).mockResolvedValue([])
      vi.mocked(upsertMyAlmondSavedDesign).mockImplementation(
        () => new Promise((resolve) => (finish = resolve as typeof finish))
      )
      vi.mocked(readDraft).mockResolvedValue(null)
      await mount({ mode: "customer", templateId: "" })
      await flush()
      await act(async () => history.change(withLayer))
      await act(async () => storage.setSaveName("내 디자인"))
      await act(async () => storage.saveNamed())
      for (
        let i = 0;
        i < 20 && !vi.mocked(upsertMyAlmondSavedDesign).mock.calls.length;
        i++
      )
        await flush()
      if (editWhileSaving)
        await act(async () =>
          history.change({ ...withLayer, background: "#00ff00" })
        )
      await act(async () => finish({ id: "s1" }))
      await flush()
    }

    it("저장하는 사이 고쳤으면 그 내용이 든 임시본을 지우지 않는다", async () => {
      await saveWith(true)

      expect(upsertMyAlmondSavedDesign).toHaveBeenCalledTimes(1)
      expect(clearDraft).not.toHaveBeenCalled()
    })

    it("저장한 것이 최신이면 임시본을 지운다", async () => {
      await saveWith(false)

      expect(upsertMyAlmondSavedDesign).toHaveBeenCalledTimes(1)
      expect(clearDraft).toHaveBeenCalledTimes(1)
    })
  })

  describe("같은 이름으로 저장", () => {
    const overwrite = async (accepted: boolean) => {
      confirm.mockResolvedValue(accepted)
      vi.mocked(listMyAlmondSavedDesigns).mockResolvedValue([
        {
          id: "old",
          productId: PRODUCT,
          size: SIZE,
          title: "내 디자인",
          status: "draft",
        },
      ] as unknown as Awaited<ReturnType<typeof listMyAlmondSavedDesigns>>)
      vi.mocked(upsertMyAlmondSavedDesign).mockResolvedValue({
        id: "old",
      } as Awaited<ReturnType<typeof upsertMyAlmondSavedDesign>>)
      vi.mocked(readDraft).mockResolvedValue(null)
      await mount({ mode: "customer", templateId: "" })
      await flush()
      await act(async () =>
        history.change({
          ...base,
          front: [
            {
              id: "l1",
              type: "rect",
              name: "상자",
              x: 0,
              y: 0,
              width: 10,
              height: 10,
              fill: "#000000",
            },
          ],
        })
      )
      await act(async () => storage.setSaveName("내 디자인"))
      await act(async () => storage.saveNamed())
      for (let i = 0; i < 20; i++) await flush()
    }

    it("확인하면 덮어쓴다", async () => {
      await overwrite(true)

      expect(confirm).toHaveBeenCalledTimes(1)
      expect(upsertMyAlmondSavedDesign).toHaveBeenCalledWith(
        expect.objectContaining({ id: "old" })
      )
    })

    it("취소하면 저장하지 않는다", async () => {
      await overwrite(false)

      expect(confirm).toHaveBeenCalledTimes(1)
      expect(upsertMyAlmondSavedDesign).not.toHaveBeenCalled()
    })
  })

  describe("다른 사람이 만든 시안 저장", () => {
    const layer = {
      id: "l1",
      type: "rect" as const,
      name: "상자",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      fill: "#000000",
    }
    const secondSave = async (accepted: boolean) => {
      confirm.mockResolvedValue(accepted)
      vi.mocked(listAdminAlmondTemplates).mockResolvedValue([])
      vi.mocked(upsertAlmondTemplate).mockResolvedValue({
        id: "a1",
      } as Awaited<ReturnType<typeof upsertAlmondTemplate>>)
      vi.mocked(getAdminAlmondTemplate).mockResolvedValue({
        design: { ...base, front: [layer] },
        createdBy: "other",
        status: "draft",
      } as unknown as Awaited<ReturnType<typeof getAdminAlmondTemplate>>)
      vi.mocked(getMyUserId).mockResolvedValue("me")
      vi.mocked(readDraft).mockResolvedValue(null)
      await mount({ mode: "designer", templateId: "" })
      await flush()
      await act(async () =>
        storage.loadNamed({ id: "a1", title: "시안" } as Parameters<
          typeof storage.loadNamed
        >[0])
      )
      for (let i = 0; i < 20; i++) await flush()
      await act(async () => storage.save())
      for (let i = 0; i < 20; i++) await flush()
    }

    it("확인하면 원본을 고친다", async () => {
      await secondSave(true)

      expect(confirm).toHaveBeenCalledTimes(1)
      expect(upsertAlmondTemplate).toHaveBeenCalledWith(
        expect.objectContaining({ id: "a1" })
      )
    })

    it("취소하면 원본은 두고 다른 이름으로 저장하는 창을 연다", async () => {
      await secondSave(false)

      expect(upsertAlmondTemplate).not.toHaveBeenCalled()
      expect(storage.saveDialog).toBe(true)
    })
  })

  it("다른 상품의 임시본은 지우고 묻지 않는다", async () => {
    vi.mocked(readDraft).mockResolvedValue({
      design: { ...drafted, productId: "other" },
      savedAt: 1,
    })
    await mount({ mode: "customer", templateId: "t1", resume: true })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    expect(clearDraft).toHaveBeenCalledTimes(1)
    expect(change).not.toHaveBeenCalled()
    expect(storage.resumeOffer).toBeNull()
  })

  it("불러오기가 끝난 뒤 고치면 2초 뒤에 임시본을 쓰고, 새로 고치면 다시 기다린다", async () => {
    vi.mocked(readDraft).mockResolvedValue(null)
    await mount({ mode: "customer", templateId: "t1" })
    await flush()
    await act(async () => resolveTemplate({ design: template }))
    await flush()

    const first = { ...template, background: "#111111" }
    const second = { ...template, background: "#222222" }
    await act(async () => history.change(first))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    await act(async () => history.change(second))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })

    expect(writeDraft).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })

    expect(writeDraft).toHaveBeenCalledTimes(1)
    expect(vi.mocked(writeDraft).mock.calls[0][1]).toEqual(second)
  })

  it("flushDraft 와 pagehide 는 기다리지 않고 바로 쓴다", async () => {
    vi.mocked(readDraft).mockResolvedValue(null)
    await mount({ mode: "customer", templateId: "" })
    await flush()

    const edited = { ...base, background: "#333333" }
    await act(async () => history.change(edited))
    await act(async () => storage.flushDraft())

    expect(writeDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"))
    })

    expect(writeDraft).toHaveBeenCalledTimes(2)
  })

  it("로그인 뒤 저장한 디자인 불러오기가 다시 돌아도 펼친 임시본을 덮지 않는다", async () => {
    const saved = { ...base, background: "#555555" }
    let pending: (() => Promise<void>) | null = null
    runAuthed = async (task) => {
      try {
        await task()
      } catch {
        pending = task
      }
    }
    vi.mocked(getMyAlmondSavedDesign)
      .mockRejectedValueOnce(new Error("UNAUTHORIZED"))
      .mockResolvedValue({
        id: "s1",
        title: "내 디자인",
        productId: PRODUCT,
        size: SIZE,
        updatedAt: "2026-12-09T00:00:00.000Z",
        design: saved,
      })
    await mount({
      mode: "customer",
      templateId: "",
      savedDesignId: "s1",
      resume: true,
    })
    await flush()

    expect(history.design).toEqual(drafted)

    await act(async () => {
      await pending?.()
    })

    expect(history.design).toEqual(drafted)
    expect(storage.dirty).toBe(true)
  })

  it("시안을 고르지 않았으면 공개 시안 목록을 기다리지 않고 임시본을 본다", async () => {
    vi.mocked(listAlmondTemplates).mockImplementation(
      () => new Promise(() => undefined)
    )
    await mount({ mode: "customer", templateId: "" })
    await flush()

    expect(listAlmondTemplates).toHaveBeenCalledTimes(1)
    expect(readDraft).toHaveBeenCalledTimes(1)
    expect(storage.resumeOffer?.design).toEqual(drafted)
  })

  it("고친 게 없어도 force 면 바로 쓰고, 아니면 쓰지 않는다", async () => {
    vi.mocked(readDraft).mockResolvedValue(null)
    await mount({ mode: "customer", templateId: "" })
    await flush()

    await act(async () => storage.flushDraft())

    expect(writeDraft).not.toHaveBeenCalled()

    await act(async () => storage.flushDraft({ force: true }))

    expect(writeDraft).toHaveBeenCalledTimes(1)
  })

  it("불러오는 중에 force 로 쓰면 아무것도 쓰지 못했으니 false 를 돌려준다", async () => {
    await mount({ mode: "customer", templateId: "t1" })
    await flush()

    let result: boolean | undefined
    await act(async () => {
      result = await storage.flushDraft({ force: true })
    })

    expect(result).toBe(false)
    expect(writeDraft).not.toHaveBeenCalled()
  })

  describe("처음 불러오기 실패", () => {
    it("시안 본문을 못 불러오면 loadFailed 가 되고 안내는 띄우지 않는다", async () => {
      vi.mocked(getAlmondTemplate).mockRejectedValueOnce(new Error("network"))
      await mount({ mode: "customer", templateId: "t1" })
      await flush()

      expect(storage.loadFailed).toBe(true)
      expect(setMessage).not.toHaveBeenCalled()
      expect(readDraft).not.toHaveBeenCalled()
    })

    it("다시 불러오기가 성공하면 loadFailed 를 내리고 디자인과 임시본 확인이 들어온다", async () => {
      vi.mocked(getAlmondTemplate).mockRejectedValueOnce(new Error("network"))
      await mount({ mode: "customer", templateId: "t1" })
      await flush()

      await act(async () => storage.retryLoad())
      await flush()

      expect(storage.loadFailed).toBe(false)

      await act(async () => resolveTemplate({ design: template }))
      await flush()

      expect(history.design).toEqual(template)
      expect(readDraft).toHaveBeenCalledTimes(1)
      expect(storage.resumeOffer?.design).toEqual(drafted)
    })

    it("저장한 디자인이 인증 외 이유로 실패하면 loadFailed 가 된다", async () => {
      vi.mocked(getMyAlmondSavedDesign).mockRejectedValueOnce(
        new Error("network")
      )
      await mount({ mode: "customer", templateId: "", savedDesignId: "s1" })
      await flush()

      expect(storage.loadFailed).toBe(true)
    })

    it("저장한 디자인이 UNAUTHORIZED 면 로그인 흐름으로 넘기고 loadFailed 는 그대로다", async () => {
      let thrown: unknown = null
      runAuthed = async (task) => {
        try {
          await task()
        } catch (error) {
          thrown = error
        }
      }
      vi.mocked(getMyAlmondSavedDesign).mockRejectedValueOnce(
        new Error("UNAUTHORIZED")
      )
      await mount({ mode: "customer", templateId: "", savedDesignId: "s1" })
      await flush()

      expect((thrown as Error | null)?.message).toBe("UNAUTHORIZED")
      expect(storage.loadFailed).toBe(false)
    })

    it("시안을 고르지 않았을 때 목록만 못 받으면 덮개 대신 안내만 한다", async () => {
      vi.mocked(listAlmondTemplates).mockRejectedValueOnce(new Error("network"))
      await mount({ mode: "customer", templateId: "" })
      await flush()

      expect(storage.loadFailed).toBe(false)
      expect(setMessage).toHaveBeenCalledWith(
        "공개 시안을 불러오지 못했습니다."
      )
    })

    it("다른 상품의 시안이면 덮개 대신 닫을 때까지 남는 안내를 띄운다", async () => {
      await mount({ mode: "customer", templateId: "t1" })
      await flush()
      await act(async () =>
        resolveTemplate({ design: { ...template, productId: "other" } })
      )
      await flush()

      expect(storage.loadFailed).toBe(false)
      expect(setMessage).toHaveBeenCalledWith(
        "다른 상품의 디자인은 불러올 수 없습니다.",
        { sticky: true }
      )
      expect(history.design).toEqual(base)
    })

    it("임시본을 펼친 뒤 다시 불러오기가 성공해도 임시본을 덮지 않는다", async () => {
      const saved = { ...base, background: "#555555" }
      let pending: (() => Promise<void>) | null = null
      runAuthed = async (task) => {
        try {
          await task()
        } catch {
          pending = task
        }
      }
      vi.mocked(getMyAlmondSavedDesign)
        .mockRejectedValueOnce(new Error("UNAUTHORIZED"))
        .mockRejectedValueOnce(new Error("network"))
        .mockResolvedValue({
          id: "s1",
          title: "내 디자인",
          productId: PRODUCT,
          size: SIZE,
          updatedAt: "2026-12-09T00:00:00.000Z",
          design: saved,
        })
      await mount({
        mode: "customer",
        templateId: "",
        savedDesignId: "s1",
        resume: true,
      })
      await flush()

      expect(history.design).toEqual(drafted)

      const edited = { ...drafted, background: "#666666" }
      await act(async () => history.change(edited))
      await act(async () => {
        await pending?.()
      })

      expect(storage.loadFailed).toBe(true)

      await act(async () => storage.retryLoad())
      await flush()

      expect(getMyAlmondSavedDesign).toHaveBeenCalledTimes(3)
      expect(storage.loadFailed).toBe(false)
      expect(history.design).toEqual(edited)
      expect(storage.dirty).toBe(true)
    })

    it("시안 패널에서 고르다 실패하면 지금처럼 안내만 한다", async () => {
      vi.mocked(readDraft).mockResolvedValue(null)
      await mount({ mode: "customer", templateId: "" })
      await flush()
      vi.mocked(getAlmondTemplate).mockRejectedValueOnce(new Error("network"))

      await act(async () =>
        storage.loadPublished({
          id: "t1",
          productId: PRODUCT,
          size: SIZE,
          title: "시안",
        } as Parameters<typeof storage.loadPublished>[0])
      )

      expect(setMessage).toHaveBeenCalledWith(
        "공개 시안을 불러오지 못했습니다.",
        { sticky: true }
      )
      expect(storage.loadFailed).toBe(false)
    })
  })

  it("디자이너 모드에서는 임시본을 읽지도 쓰지도 않는다", async () => {
    vi.mocked(listAlmondTemplates).mockClear()
    await mount({ mode: "designer", templateId: "" })
    await flush()

    await act(async () => history.change({ ...base, background: "#444444" }))
    await act(async () => storage.flushDraft())
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"))
      await vi.advanceTimersByTimeAsync(5000)
    })

    expect(readDraft).not.toHaveBeenCalled()
    expect(writeDraft).not.toHaveBeenCalled()
    expect(clearDraft).not.toHaveBeenCalled()
  })
})
