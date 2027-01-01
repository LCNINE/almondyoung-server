import { beforeEach, describe, expect, it, vi } from "vitest"

// 클립아트 묶음(약 1.9MB)이 상품 페이지에 딸려 가지 않아야 하고, 그러면서도 인쇄 파일에서 빠지면 안 된다
describe("클립아트 늦게 불러오기", () => {
  beforeEach(() => vi.resetModules())

  async function clipartDesign(clipartId = "cat") {
    const { newDesign } = await import("./document")
    const { makeLayer } = await import("./layer")
    const design = newDesign("card")
    design.front = [
      {
        ...makeLayer("clipart", design),
        id: "art",
        clipartId,
        fill: "#000000",
      },
    ]
    return design
  }

  it("시안 그리기 모듈을 불러오는 것만으로는 클립아트를 받지 않는다", async () => {
    await import("../components/graphic")
    await import("../components/print-svg")
    await import("./document")
    const { clipartData } = await import("./clipart-store")

    expect(clipartData()).toBeUndefined()
  })

  it("클립아트가 있는 시안은 다 받은 뒤 그려 인쇄 파일에 그림이 들어간다", async () => {
    const design = await clipartDesign()
    const { printSvg } = await import("../components/print-svg")

    expect(await printSvg(design, "front", 0)).toContain(
      'href="data:image/svg+xml'
    )
  })

  it("클립아트가 없는 시안을 그릴 때는 받지 않는다", async () => {
    const { newDesign } = await import("./document")
    const { printSvg } = await import("../components/print-svg")
    const { clipartData } = await import("./clipart-store")

    await printSvg({ ...newDesign("card"), front: [] }, "front", 0)

    expect(clipartData()).toBeUndefined()
  })

  it("받지 못하면 그림이 빠진 채 인쇄하지 않고 실패하고, 다음 시도에서 다시 받는다", async () => {
    vi.doMock("./clipart-data", () => {
      throw new Error("chunk load failed")
    })
    const design = await clipartDesign()
    const { printSvg } = await import("../components/print-svg")

    await expect(printSvg(design, "front", 0)).rejects.toThrow()

    vi.doUnmock("./clipart-data")
    expect(await printSvg(design, "front", 0)).toContain(
      'href="data:image/svg+xml'
    )
  })
})
