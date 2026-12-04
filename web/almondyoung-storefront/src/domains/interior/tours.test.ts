import { describe, expect, it } from "vitest"
import type { InteriorTourDto } from "@/lib/types/dto/interior-tour"
import { toInteriorTour } from "./tours"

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
