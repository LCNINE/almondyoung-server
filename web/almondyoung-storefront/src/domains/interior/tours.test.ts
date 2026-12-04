import { describe, expect, it } from "vitest"
import type { InteriorTourDto } from "@/lib/types/dto/interior-tour"
import {
  buildInteriorListView,
  isInteriorTourId,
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
  modelFileId: null,
  contactName: null,
  contactPhone: null,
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

  it("leaves modelUrl undefined when modelFileId is null", () => {
    expect(toInteriorTour(dto()).modelUrl).toBeUndefined()
  })

  it("makes modelUrl when modelFileId exists", () => {
    expect(toInteriorTour(dto({ modelFileId: "glb-1" })).modelUrl).toContain(
      "glb-1"
    )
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

describe("buildInteriorListView", () => {
  const tours = [
    toInteriorTour(dto({ id: "a", categoryId: "c1" })),
    toInteriorTour(dto({ id: "b", categoryId: "c2" })),
  ]
  const categories = [category("c1"), category("c2")]

  it("shows the all-empty state when the categories call failed", () => {
    expect(buildInteriorListView(tours, null, undefined)).toEqual({
      tours: [],
      filters: [],
      empty: "all",
    })
  })

  it("shows the all-empty state when the tours call failed or is empty", () => {
    expect(buildInteriorListView(null, categories, undefined).empty).toBe("all")
    expect(buildInteriorListView([], categories, "c1").empty).toBe("all")
  })

  it("filters by category and keeps the chips", () => {
    const view = buildInteriorListView(tours, categories, "c2")

    expect(view.tours.map((item) => item.id)).toEqual(["b"])
    expect(view.filters).toHaveLength(2)
    expect(view.empty).toBeNull()
  })

  it("shows the category-empty state for a category with no tours", () => {
    expect(buildInteriorListView(tours, categories, "c9").empty).toBe(
      "category"
    )
  })
})

describe("isInteriorTourId", () => {
  it("accepts a uuid and rejects an old slug", () => {
    expect(isInteriorTourId("0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(true)
    expect(isInteriorTourId("nail-atelier")).toBe(false)
  })
})
