import { describe, expect, it } from "vitest"
import type { InteriorTourDto } from "@/lib/types/dto/interior-tour"
import {
  buildInteriorListView,
  isInteriorTourId,
  toAreaBand,
  toInteriorTour,
} from "./tours"

const category = (id: string) => ({
  id,
  name: "업종",
  sortOrder: 0,
  tourCount: 1,
})

const dto = (patch: Partial<InteriorTourDto> = {}): InteriorTourDto => ({
  id: "t1",
  name: "테스트 매장",
  categoryId: "c1",
  categoryName: "네일",
  photoFileIds: ["file-b", "file-a", "file-c"],
  siteUrl: null,
  siteFileName: null,
  siteSizeBytes: null,
  contactName: null,
  contactPhone: null,
  areaBand: null,
  ...patch,
})

describe("toInteriorTour", () => {
  it("makes photo urls in the order of photoFileIds", () => {
    const tour = toInteriorTour(dto())

    expect(tour.photoUrls).toHaveLength(3)
    expect(tour.photoUrls[0]).toContain("file-b")
    expect(tour.photoUrls[1]).toContain("file-a")
    expect(tour.photoUrls[2]).toContain("file-c")
  })

  it("siteUrl 이 null 이면 undefined 로 둔다", () => {
    expect(toInteriorTour(dto()).siteUrl).toBeUndefined()
  })

  it("siteUrl 이 있으면 그대로 옮긴다", () => {
    const siteUrl = "https://sites.example/interior/a/index.html"

    expect(toInteriorTour(dto({ siteUrl })).siteUrl).toBe(siteUrl)
  })

  it("leaves contact undefined without a phone", () => {
    expect(
      toInteriorTour(dto({ contactName: "담당자" })).contact
    ).toBeUndefined()
  })

  it("keeps contact with a phone and falls back to an empty name", () => {
    expect(
      toInteriorTour(
        dto({ contactName: "담당자", contactPhone: "010-0000-0000" })
      ).contact
    ).toEqual({ name: "담당자", phone: "010-0000-0000" })
    expect(
      toInteriorTour(dto({ contactPhone: "010-0000-0000" })).contact
    ).toEqual({ name: "", phone: "010-0000-0000" })
  })
})

describe("acceptsQuotes", () => {
  it("전화번호까지 있을 때만 온라인 신청을 연다", () => {
    const open = { acceptsQuotes: true, contactPhone: "010-0000-0000" }

    expect(toInteriorTour(dto(open)).acceptsQuotes).toBe(true)
    expect(toInteriorTour(dto({ acceptsQuotes: true })).acceptsQuotes).toBe(
      false
    )
    expect(
      toInteriorTour(dto({ contactPhone: "010-0000-0000" })).acceptsQuotes
    ).toBe(false)
  })
})

describe("buildInteriorListView", () => {
  const tours = [
    toInteriorTour(dto({ id: "a", categoryId: "c1", areaBand: "11_15" })),
    toInteriorTour(dto({ id: "b", categoryId: "c2", areaBand: "11_15" })),
    toInteriorTour(dto({ id: "c", categoryId: "c2", areaBand: "OVER_30" })),
    toInteriorTour(dto({ id: "d", categoryId: "c2" })),
  ]
  const categories = [category("c1"), category("c2")]
  const count = (items: { id: string; count: number }[], id: string) =>
    items.find((item) => item.id === id)?.count

  it("shows the all-empty state when the categories call failed", () => {
    expect(buildInteriorListView(tours, null, {}).empty).toBe("all")
  })

  it("shows the all-empty state when the tours call failed or is empty", () => {
    expect(buildInteriorListView(null, categories, {}).empty).toBe("all")
    expect(
      buildInteriorListView([], categories, { categoryId: "c1" }).empty
    ).toBe("all")
  })

  it("shows every tour, including ones without an area band, when nothing is picked", () => {
    const view = buildInteriorListView(tours, categories, {})

    expect(view.tours).toHaveLength(4)
    expect(view.total).toBe(4)
    expect(count(view.categories, "c2")).toBe(3)
    expect(count(view.areaBands, "11_15")).toBe(2)
  })

  it("filters by category and area band together", () => {
    const view = buildInteriorListView(tours, categories, {
      categoryId: "c2",
      areaBand: "11_15",
    })

    expect(view.tours.map((item) => item.id)).toEqual(["b"])
    expect(view.empty).toBeNull()
  })

  it("counts categories within the picked area band and bands within the picked category", () => {
    const byArea = buildInteriorListView(tours, categories, {
      areaBand: "OVER_30",
    })
    const byCategory = buildInteriorListView(tours, categories, {
      categoryId: "c1",
    })

    expect(count(byArea.categories, "c1")).toBe(0)
    expect(count(byArea.categories, "c2")).toBe(1)
    expect(count(byCategory.areaBands, "11_15")).toBe(1)
    expect(count(byCategory.areaBands, "OVER_30")).toBe(0)
  })

  it("shows the filtered-empty state when nothing matches", () => {
    expect(
      buildInteriorListView(tours, categories, { categoryId: "c9" }).empty
    ).toBe("filtered")
  })
})

describe("toAreaBand", () => {
  it("keeps a known band and drops anything else", () => {
    expect(toAreaBand("16_20")).toBe("16_20")
    expect(toAreaBand("12")).toBeUndefined()
    expect(toAreaBand(undefined)).toBeUndefined()
  })
})

describe("isInteriorTourId", () => {
  it("accepts a uuid and rejects an old slug", () => {
    expect(isInteriorTourId("0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(true)
    expect(isInteriorTourId("nail-atelier")).toBe(false)
  })
})
