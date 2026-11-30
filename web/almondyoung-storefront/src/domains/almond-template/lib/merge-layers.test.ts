import { beforeEach, describe, expect, it, vi } from "vitest"
import { effectPadding } from "../components/graphic"
import { layerBounds } from "./canvas-math"
import { PRINT_SPECS, type PrintKind } from "./catalog"
import {
  MAX_IMAGE_FILE_BYTES,
  layerImageDpi,
  newDesign,
  parseDesign,
  type Layer,
} from "./document"
import { toggleSmooth, withoutPoint } from "../hooks/use-pen-tool"
import { FRAME_PATHS } from "./art-library"
import { DRAW_ART } from "./draw-art"
import { layerPathData, splitContours, toAbsolute } from "./path-shape"
import { rasterize } from "./design-images"
import { rememberPreview } from "./image-previews"
import {
  mergeBounds,
  mergeDownReason,
  groupMergedLayers,
  isVectorMerge,
  mergeMaxPx,
  rasterMergedLayer,
  replaceMergedLayers,
  unitedShape,
} from "./merge-layers"

vi.mock("./design-images", () => ({ rasterize: vi.fn() }))
vi.mock("./image-previews", async (original) => ({
  ...(await original<typeof import("./image-previews")>()),
  rememberPreview: vi.fn().mockResolvedValue(undefined),
}))

const layer = (id: string, patch: Partial<Layer> = {}): Layer => ({
  id,
  name: id,
  type: "rect",
  x: 0,
  y: 0,
  width: 20,
  height: 10,
  fill: "#ff0000",
  ...patch,
})

beforeEach(() => vi.clearAllMocks())

describe("아래 레이어와 병합", () => {
  it.each([
    [{ type: "text" }, {}, "텍스트"],
    [{}, { type: "text" }, "텍스트"],
    [{ visible: false }, {}, "숨긴"],
    [{}, { visible: false }, "숨긴"],
    [{ locked: true }, {}, "잠금"],
    [{}, { locked: true }, "잠금"],
    [{ type: "rect", text: "OPEN" }, {}, "텍스트"],
    [{}, { blendMode: "multiply" }, "혼합 모드"],
    [{ type: "rect", blur: 50 }, {}, "필터"],
    [{}, { shadow: true, shadowMultiply: true }, "필터"],
    [{}, { knockout: true }, "뚫기"],
  ] as [Partial<Layer>, Partial<Layer>, string][])(
    "양쪽 레이어의 제한을 확인한다",
    (lower, upper, reason) => {
      expect(
        mergeDownReason([layer("a", lower), layer("b", upper)], "b", "designer")
      ).toContain(reason)
    }
  )

  it("맨 아래와 없는 레이어, 고객 편집 제한을 확인한다", () => {
    const layers = [layer("a", { editable: false }), layer("b")]

    expect(mergeDownReason(layers, "a", "designer")).toContain(
      "아래 레이어가 없습니다"
    )
    expect(mergeDownReason(layers, "missing", "designer")).toBeTruthy()
    expect(mergeDownReason(layers, "b", "customer")).toContain("편집할 수 없는")
    expect(mergeDownReason(layers, "b", "designer")).toBe("")
  })

  it("바로 아래 자리에서 두 레이어만 교체한다", () => {
    const layers = [layer("a"), layer("b"), layer("c"), layer("d")]
    const merged = layer("merged")

    expect(replaceMergedLayers(layers, "c", merged)).toEqual([
      layers[0],
      merged,
      layers[3],
    ])
    expect(layers).toHaveLength(4)
    expect(() => replaceMergedLayers(layers, "a", merged)).toThrow()
  })

  it("회전한 상자의 합집합을 사용한다", () => {
    expect(
      mergeBounds([layer("a"), layer("b", { x: 30, rotation: 90 })])
    ).toEqual({
      x: 0,
      y: -5,
      width: 45,
      height: 20,
    })
  })

  it("회전과 반전에도 그림자·글로우 필터 영역과 테두리를 포함한다", () => {
    const decorated = layer("a", {
      rotation: 45,
      flipX: true,
      shadow: true,
      shadowX: -12,
      shadowY: 20,
      shadowBlur: 4,
      glow: true,
      glowSize: 8,
      glowSpread: 50,
      stroke: "#000000",
      strokeWidth: 6,
    })
    const pad = effectPadding(decorated) + 12
    const expected = layerBounds({
      ...decorated,
      x: -pad,
      y: -pad,
      width: decorated.width + pad * 2,
      height: decorated.height + pad * 2,
    })
    const box = mergeBounds([decorated])

    expect(box.x).toBeCloseTo(expected.x0)
    expect(box.y).toBeCloseTo(expected.y0)
    expect(box.width).toBeCloseTo(expected.x1 - expected.x0)
    expect(box.height).toBeCloseTo(expected.y1 - expected.y0)
    expect(
      mergeBounds([layer("stroke", { stroke: "#000000", strokeWidth: 6 })]).x
    ).toBeLessThanOrEqual(-12)
  })

  it("선 끝모양·바깥 곡선 핸들·가장자리 흐림을 자르지 않는다", () => {
    const line = layer("line", {
      type: "line",
      lineStart: "arrow",
      lineStartSize: 3,
      strokeWidth: 2,
    })
    const path = layer("path", {
      type: "path",
      pathPoints: [
        { x: 0, y: 0, ox: 2, oy: -2 },
        { x: 1, y: 1 },
      ],
    })

    expect(mergeBounds([line]).x).toBeLessThan(-24)
    expect(mergeBounds([path]).y).toBeLessThanOrEqual(-20)
    expect(
      mergeBounds([layer("blur", { edgeBlur: 100 })]).width
    ).toBeGreaterThan(20)
  })

  it.each(Object.keys(PRINT_SPECS) as PrintKind[])(
    "%s의 파일 축척과 최소 DPI를 충족한다",
    (kind) => {
      const box = { width: 53.7, height: 0.1 }
      const maxPx = mergeMaxPx(kind, box)
      const image = layer("merged", {
        ...box,
        type: "image",
        image: "data:image/png;base64,AA==",
        pixelWidth: Math.ceil(maxPx),
        pixelHeight: Math.ceil((maxPx * box.height) / box.width),
      })

      expect(layerImageDpi(kind, image)).toBeGreaterThanOrEqual(
        PRINT_SPECS[kind].minImageDpi
      )
    }
  )

  it("큰 상품은 긴 변과 총 픽셀 수를 제한한다", () => {
    for (const box of [
      { width: 3000, height: 3000 },
      { width: 3000, height: 1 },
    ]) {
      const maxPx = mergeMaxPx("pet", box)
      const height = Math.ceil((maxPx * box.height) / box.width)

      expect(maxPx).toBeLessThanOrEqual(8192)
      expect(maxPx * height).toBeLessThanOrEqual(16_000_000)
    }
  })

  it.each([true, false])(
    "원본 SVG 순서와 이미지 저장 경로를 사용하고 공통 그룹만 남긴다 (%s)",
    async (sameGroup) => {
      const canvas = {
        width: 500,
        height: 250,
        toDataURL: vi.fn().mockReturnValue("data:image/png;base64,AA=="),
      } as unknown as HTMLCanvasElement
      vi.mocked(rasterize).mockResolvedValue(canvas)
      const lower = layer("lower", {
        groupId: "g",
        groupName: "패턴",
        rotation: 10,
        opacity: 0.5,
      })
      const upper = layer("upper", {
        fill: "#0000ff",
        groupId: sameGroup ? "g" : "other",
        shadow: true,
      })
      const result = await rasterMergedLayer(newDesign("card"), lower, upper)
      const [markup, previews, , options] = vi.mocked(rasterize).mock.calls[0]

      expect(markup.indexOf('fill="#ff0000"')).toBeLessThan(
        markup.indexOf('fill="#0000ff"')
      )
      expect(markup).not.toContain('fill="#ffffff"')
      expect(previews).toEqual({})
      expect(options).toEqual({ originals: true })
      expect(canvas.toDataURL).toHaveBeenCalledWith("image/png")
      expect(rememberPreview).toHaveBeenCalledWith(result.image, canvas)
      expect(result).toMatchObject({
        type: "image",
        name: "lower",
        locked: false,
        pixelWidth: 500,
        pixelHeight: 250,
        opacity: 1,
      })
      expect(result.groupId).toBe(sameGroup ? "g" : undefined)
      expect(result.groupName).toBe(sameGroup ? "패턴" : undefined)
      expect(result.rotation).toBeUndefined()
      expect(result.shadow).toBeUndefined()
      expect(result.id).not.toBe(lower.id)
    }
  )

  it("래스터화가 실패하면 결과를 만들지 않는다", async () => {
    vi.mocked(rasterize).mockRejectedValue(new Error("image failed"))

    await expect(
      rasterMergedLayer(newDesign("card"), layer("a"), layer("b"))
    ).rejects.toThrow("image failed")
    expect(rememberPreview).not.toHaveBeenCalled()
  })
})

it("저장 용량을 넘는 결과는 원본을 대체하지 않는다", async () => {
  vi.mocked(rasterize).mockResolvedValue({
    toDataURL: () =>
      "data:image/png;base64," +
      "A".repeat(Math.ceil((MAX_IMAGE_FILE_BYTES * 4) / 3)),
  } as HTMLCanvasElement)

  await expect(
    rasterMergedLayer(newDesign("card"), layer("a"), layer("b"))
  ).rejects.toThrow("4MB")
  expect(rememberPreview).not.toHaveBeenCalled()
})

describe("도형끼리 병합", () => {
  it("사진이 섞이지 않았을 때만 그룹으로 묶는다", () => {
    expect(isVectorMerge(layer("a"), layer("b", { type: "path" }))).toBe(true)
    expect(isVectorMerge(layer("a"), layer("b", { type: "image" }))).toBe(false)
    expect(isVectorMerge(layer("a", { image: "data:x" }), layer("b"))).toBe(
      false
    )
  })

  it("아래 레이어의 그룹을 이어 쓰고 레이어는 그대로 둔다", () => {
    const layers = [
      layer("a", { groupId: "g", groupName: "패턴" }),
      layer("b", { groupId: "g", groupName: "패턴" }),
      layer("c", { groupId: "other", groupName: "다른" }),
      layer("d"),
    ]
    const result = groupMergedLayers(layers, "c")

    expect(
      result.map((item) => [item.id, item.groupId, item.groupName])
    ).toEqual([
      ["a", "g", "패턴"],
      ["b", "g", "패턴"],
      ["c", "g", "패턴"],
      ["d", undefined, undefined],
    ])
  })

  it("둘 다 그룹이 없으면 새 그룹을 만든다", () => {
    const [a, b] = groupMergedLayers([layer("a"), layer("b")], "b")

    expect(a.groupId).toBeTruthy()
    expect(b.groupId).toBe(a.groupId)
    expect(a.groupName).toBe("그룹 1")
    expect(() => groupMergedLayers([layer("a")], "a")).toThrow()
  })
})

describe("도형 합치기", () => {
  it("겹친 두 사각형을 위 레이어 색의 펜 도형 하나로 합친다", () => {
    const result = unitedShape(
      layer("a"),
      layer("b", { x: 10, y: 5, fill: "#0000ff" })
    )

    expect(result).toMatchObject({
      type: "path",
      pathClosed: true,
      fill: "#0000ff",
      x: 0,
      y: 0,
      width: 30,
      height: 15,
    })
    expect(result?.pathPoints).toHaveLength(8)
  })

  it("회전한 도형은 돌아간 자리 그대로 합친다", () => {
    const result = unitedShape(
      layer("a", { width: 10, height: 10 }),
      layer("b", { x: 5, y: 0, width: 10, height: 10, rotation: 45 })
    )

    expect(result?.rotation).toBeUndefined()
    expect(result?.width).toBeCloseTo(5 + 5 + 5 * Math.SQRT2, 2)
    expect(result?.height).toBeCloseTo(10 * Math.SQRT2, 2)
  })

  it("원은 곡선을 잘게 나눠 400점 안에 담는다", () => {
    const result = unitedShape(
      layer("a", { type: "ellipse" }),
      layer("b", { type: "ellipse", x: 5 })
    )

    expect(result?.pathPoints?.length).toBeGreaterThan(16)
    expect(result?.pathPoints?.length).toBeLessThanOrEqual(400)
  })

  it("한쪽이라도 고객 편집을 막았으면 합친 도형도 막는다", () => {
    expect(
      unitedShape(layer("a", { editable: false }), layer("b", { x: 10 }))
        ?.editable
    ).toBe(false)
  })

  const holes = (merged: Layer | null) =>
    splitContours(merged?.pathPoints ?? []).map((contour) => {
      const points = toAbsolute(contour, merged!)

      return points.reduce((sum, p, i) => {
        const q = points[(i + 1) % points.length]

        return sum + (p.x * q.y - q.x * p.y) / 2
      }, 0)
    })

  const area = (merged: Layer | null) =>
    Math.abs(holes(merged).reduce((sum, value) => sum + value, 0))

  it("떨어진 도형은 조각이 둘인 도형 하나가 된다", () => {
    const result = unitedShape(layer("a"), layer("b", { x: 50 }))

    expect(holes(result)).toHaveLength(2)
    expect(area(result)).toBeCloseTo(400, 1)
    expect(result).toMatchObject({ x: 0, width: 70, height: 10 })
    expect(layerPathData(result!).match(/M/g)).toHaveLength(2)
    expect(layerPathData(result!).match(/Z/g)).toHaveLength(2)
  })

  it("가운데가 비면 구멍이 남고, 그 위에 다시 합쳐도 구멍이 유지된다", () => {
    const u = layer("u", {
      type: "path",
      pathClosed: true,
      width: 30,
      height: 30,
      pathPoints: [
        [0, 0],
        [1 / 3, 0],
        [1 / 3, 2 / 3],
        [2 / 3, 2 / 3],
        [2 / 3, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ].map(([x, y]) => ({ x, y })),
    })
    const ring = unitedShape(u, layer("cap", { width: 30, height: 10 }))

    expect(holes(ring)).toHaveLength(2)
    expect(area(ring)).toBeCloseTo(800, 0)

    const again = unitedShape(ring!, layer("far", { x: 50 }))

    expect(holes(again)).toHaveLength(3)
    expect(area(again)).toBeCloseTo(1000, 0)
  })

  it("구멍 안에 놓인 조각도 남는다", () => {
    const ring = unitedShape(
      layer("edge", {
        type: "ellipse",
        fill: "none",
        stroke: "#00ff00",
        strokeWidth: 2,
        width: 40,
        height: 40,
      }),
      layer("dot", { x: 15, y: 15, width: 10, height: 10 })
    )

    expect(holes(ring)).toHaveLength(3)
    expect(area(ring)).toBeCloseTo(Math.PI * (21 ** 2 - 19 ** 2) + 100, -1)
    expect(holes(unitedShape(ring!, layer("far", { x: 60 })))).toHaveLength(4)
  })

  it("선은 두께만큼의 면이 되고 선 색을 이어받는다", () => {
    const result = unitedShape(
      layer("a"),
      layer("b", {
        type: "line",
        x: 50,
        stroke: "#0000ff",
        strokeWidth: 2,
      })
    )

    // 네모 끝이 양쪽으로 두께의 반씩 나간다
    expect(area(result)).toBeCloseTo(200 + 22 * 2, 1)
    expect(result).toMatchObject({ fill: "#0000ff", strokeWidth: 0 })
    expect(result?.stroke).toBeUndefined()
  })

  it("점선은 조각마다, 화살표는 촉까지 합친다", () => {
    const dashes = unitedShape(
      layer("a"),
      layer("b", { type: "line", x: 50, strokeWidth: 1, lineDash: [4, 2] })
    )
    const arrow = unitedShape(
      layer("a"),
      layer("b", { type: "line", x: 50, strokeWidth: 1, lineEnd: "arrow" })
    )

    expect(holes(dashes)).toHaveLength(1 + 4)
    expect(holes(arrow)).toHaveLength(2)
    expect(arrow!.x + arrow!.width).toBeCloseTo(70, 1)
  })

  it.each([
    "ring",
    "dot",
    "chevron",
    "bar",
    "square",
    "diamond",
    "notched",
  ] as const)("%s 끝모양 선을 합친다", (lineEnd) => {
    expect(
      unitedShape(
        layer("a"),
        layer("b", { type: "line", x: 50, strokeWidth: 1, lineEnd })
      )
    ).not.toBeNull()
  })

  it("열린 펜 선과 손그림, 모양틀도 합친다", () => {
    const open = layer("b", {
      type: "path",
      x: 50,
      fill: "none",
      stroke: "#111111",
      strokeWidth: 1,
      strokeRound: true,
      pathPoints: [
        { x: 0, y: 0.5, ox: 0.17, oy: 0 },
        { x: 0.5, y: 0.5, ix: 0.33, iy: 1, ox: 0.67, oy: 0 },
        { x: 1, y: 0.5, ix: 0.83, iy: 1 },
      ],
    })

    expect(holes(unitedShape(layer("a"), open))).toHaveLength(2)

    for (const shapeVariant of [
      ...Object.keys(DRAW_ART),
      ...Object.keys(FRAME_PATHS),
    ]) {
      const result = unitedShape(
        layer("a"),
        layer("b", { x: 50, width: 30, height: 30, shapeVariant })
      )

      expect(result, shapeVariant).not.toBeNull()
      expect(area(result), shapeVariant).toBeGreaterThan(210)
      expect(result!.width, shapeVariant).toBeLessThan(90)
    }
  })

  it("속이 빈 도형 안에 든 도형도 각자 두께 그대로 남는다", () => {
    const outline = { type: "ellipse", fill: "none" } as const
    const result = unitedShape(
      layer("outer", {
        ...outline,
        stroke: "#111111",
        strokeWidth: 4,
        width: 40,
        height: 40,
      }),
      layer("inner", {
        ...outline,
        stroke: "#cc4477",
        strokeWidth: 2,
        x: 10,
        y: 10,
        width: 20,
        height: 20,
      })
    )

    expect(holes(result)).toHaveLength(4)
    expect(area(result)).toBeCloseTo(
      Math.PI * (22 ** 2 - 18 ** 2 + 11 ** 2 - 9 ** 2),
      -1
    )
    expect(result).toMatchObject({ fill: "#cc4477", strokeWidth: 0 })
  })

  it("일부만 겹친 속이 빈 도형은 겹친 선까지 남는다", () => {
    const outline = { fill: "none", stroke: "#111111", strokeWidth: 1 }
    const result = unitedShape(
      layer("a", outline),
      layer("b", { ...outline, x: 10 })
    )

    // 바깥 사각형 하나에 빈칸 셋
    expect(holes(result)).toHaveLength(4)
    expect(area(result)).toBeCloseTo(31 * 11 - 9 * 9 * 3, 1)
  })

  it("큰 현수막의 가는 선도 두께가 어긋나지 않는다", () => {
    const result = unitedShape(
      layer("a", { width: 3000, height: 10 }),
      layer("b", {
        y: 900,
        width: 3000,
        height: 0.5,
        type: "line",
        strokeWidth: 0.5,
      })
    )

    expect(area(result) - 30000).toBeCloseTo(3000.5 * 0.5, -2)
  })

  it.each(["clipart", "qr", "frame", "effect"] as const)(
    "%s 는 합치지 않는다",
    (type) => {
      expect(unitedShape(layer("a"), layer("b", { type }))).toBeNull()
    }
  )

  it("합친 도형은 저장 검사를 통과한다", () => {
    const design = newDesign("card")
    const result = unitedShape(
      layer("a"),
      layer("b", { x: 30, strokeWidth: 0 })
    )

    expect(() => parseDesign({ ...design, front: [result!] })).not.toThrow()
  })
})

describe("윤곽이 여럿인 도형의 점 편집", () => {
  const points = unitedShape(layer("a"), layer("b", { x: 50 }))!.pathPoints!

  it("점을 지워도 조각이 이어 붙지 않고, 최소 점만 남은 조각은 통째로 사라진다", () => {
    const seven = withoutPoint(points, 4, true)!

    expect(splitContours(seven).map((c) => c.length)).toEqual([4, 3])
    expect(
      splitContours(withoutPoint(seven, 5, true)!).map((c) => c.length)
    ).toEqual([4])
    expect(withoutPoint(points.slice(0, 3), 0, true)).toBeNull()
  })

  it("곡선으로 바꿀 때 같은 조각의 이웃만 본다", () => {
    const smooth = toggleSmooth(points, 4, true)

    expect(Math.abs(smooth[4].ix! - smooth[4].x)).toBeLessThan(0.3)
    expect(smooth[4].start).toBe(true)
    expect(toggleSmooth(smooth, 4, true)[4].start).toBe(true)
  })
})
