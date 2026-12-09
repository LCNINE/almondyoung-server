import { describe, expect, it } from "vitest"
import type { Layer } from "./document"
import { mm } from "./layer"
import {
  COMPACT_FIT_MARGIN,
  FIT_MARGIN,
  cropToBox,
  anchoredScroll,
  fitScale,
  handleHitRadius,
  pinchZoom,
  touchDistance,
  touchMidpoint,
  gaps,
  currentCrop,
  panCrop,
  panPhoto,
  photoEditOffsets,
  rotateLayer,
  scaleIntoBox,
  scalePhoto,
  snapBox,
} from "./canvas-math"

const paper = { widthMm: 100, heightMm: 60 }
const photo: Layer = {
  id: "p",
  type: "image",
  name: "사진",
  x: 10,
  y: 10,
  width: 40,
  height: 20,
  fill: "#000000",
  image: "data:image/png;base64,AA==",
  pixelWidth: 2000,
  pixelHeight: 1000,
}

describe("스마트 가이드", () => {
  it("가운데가 종이 가운데에 가까우면 붙이고 그 선을 알려준다", () => {
    const snap = snapBox({ x0: 29, x1: 69, y0: 3, y1: 13 }, [], paper, 2)
    expect(snap.dx).toBeCloseTo(1)
    expect(snap.guides.x).toEqual([50])
  })
  it("다른 요소의 끝선에 시작선을 맞춘다", () => {
    const other = { x0: 0, x1: 20, y0: 40, y1: 50 }
    const snap = snapBox({ x0: 21, x1: 31, y0: 10, y1: 15 }, [other], paper, 2)
    expect(snap.dx).toBeCloseTo(-1)
  })
  it("멀면 그대로 둔다", () => {
    const snap = snapBox({ x0: 11, x1: 21, y0: 21, y1: 26 }, [], paper, 1)
    expect([snap.dx, snap.dy, snap.guides.x.length]).toEqual([0, 0, 0])
  })
})

describe("묶음 크기 조절", () => {
  it.each([
    [0.3, 0.3],
    [0.1, 0.1],
    [0.05, 0.1],
    [0.01, 0.1],
  ])("축소된 크기 %smm를 %smm로 제한한다", (size, expected) => {
    const from = { x0: 0, y0: 0, x1: 1, y1: 1 }
    const to = { x0: 0, y0: 0, x1: size, y1: size }
    const layer = { ...photo, x: 0, y: 0, width: 1, height: 1 }

    expect(scaleIntoBox(layer, from, to)).toMatchObject({
      width: expected,
      height: expected,
    })
    expect(mm(expected)).toBe(expected)
  })

  it("묶음 상자를 두 배로 늘리면 구성원 위치·크기도 두 배가 된다", () => {
    const from = { x0: 10, y0: 10, x1: 50, y1: 30 }
    const to = { x0: 10, y0: 10, x1: 90, y1: 50 }
    expect(
      scaleIntoBox({ ...photo, x: 30, y: 20, width: 20, height: 10 }, from, to)
    ).toEqual({
      x: 50,
      y: 30,
      width: 40,
      height: 20,
    })
  })
})

describe("묶음 회전", () => {
  const box = { ...photo, x: 10, y: 10, width: 20, height: 10 }

  it("가운데를 중심으로 자리와 각도를 함께 돌린다", () => {
    expect(rotateLayer(box, { x: 40, y: 15 }, 90)).toEqual({
      x: 30,
      y: -10,
      rotation: 90,
    })
  })

  it("각도는 -180~180 으로 접어 저장 한도를 넘지 않는다", () => {
    expect(
      rotateLayer({ ...box, rotation: 350 }, { x: 40, y: 15 }, 170).rotation
    ).toBe(160)
    expect(
      rotateLayer({ ...box, rotation: -170 }, { x: 40, y: 15 }, -200).rotation
    ).toBe(-10)
  })
})

describe("사진 자르기", () => {
  it.each([0.3, 0.1])("사진을 %smm까지 자를 수 있다", (size) => {
    const cut = cropToBox(photo, {
      x: 10,
      y: 10,
      width: size,
      height: size,
    })

    expect(cut).toMatchObject({ width: size, height: size })
  })

  it("최소 크기보다 작은 사진 자르기는 적용하지 않는다", () => {
    expect(
      cropToBox(photo, { x: 10, y: 10, width: 0.05, height: 0.05 })
    ).toEqual({})
  })

  it("비율이 같은 사진은 처음엔 전체가 보인다", () => {
    expect(currentCrop(photo)).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })
  it("상자를 줄이면 사진은 제자리에 두고 그 구간만 남긴다", () => {
    const cut = cropToBox(photo, { x: 20, y: 10, width: 20, height: 20 })
    expect(cut.crop).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 })
    expect([cut.x, cut.width]).toEqual([20, 20])
  })
  it("상자는 사진 밖으로 나가지 않는다", () => {
    const cut = cropToBox(photo, { x: 0, y: 0, width: 80, height: 80 })
    expect([cut.x, cut.y, cut.width, cut.height]).toEqual([10, 10, 40, 20])
  })
  it("안쪽을 끌면 사진만 밀리고 원본 끝에서 멈춘다", () => {
    const cropped = {
      ...photo,
      ...cropToBox(photo, { x: 20, y: 10, width: 20, height: 20 }),
    }
    expect(panCrop(cropped, 5, 0).crop?.x).toBeCloseTo(0.125)
    expect(panCrop(cropped, 100, 0).crop?.x).toBe(0)
  })
})

describe("gaps", () => {
  it("떨어진 두 상자는 사이 거리 하나를 겹친 높이 가운데에 잰다", () => {
    expect(
      gaps({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 15, y0: 4, x1: 20, y1: 20 })
    ).toEqual([{ x1: 10, y1: 7, x2: 15, y2: 7, mm: 5 }])
  })

  it("안에 든 상자는 바깥 상자 네 변까지 잰다", () => {
    expect(
      gaps({ x0: 2, y0: 3, x1: 8, y1: 9 }, { x0: 0, y0: 0, x1: 10, y1: 10 })
    ).toEqual([
      { x1: 0, y1: 6, x2: 2, y2: 6, mm: 2 },
      { x1: 8, y1: 6, x2: 10, y2: 6, mm: 2 },
      { x1: 5, y1: 0, x2: 5, y2: 3, mm: 3 },
      { x1: 5, y1: 9, x2: 5, y2: 10, mm: 1 },
    ])
  })

  it("한 축에서 비스듬히 겹치면 그 축은 재지 않는다", () => {
    expect(
      gaps({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 5, y0: 20, x1: 15, y1: 30 })
    ).toEqual([{ x1: 7.5, y1: 10, x2: 7.5, y2: 20, mm: 10 }])
  })
})

describe("도형 사진 이동", () => {
  const frame: Layer = {
    ...photo,
    type: "frame",
    imageOffsetMode: "cover",
    width: 20,
    height: 20,
  }

  it("cover 여유 폭으로 델타를 환산하고 여유 없는 축은 유지한다", () => {
    expect(panPhoto(frame, 5, 10)).toEqual({
      imageOffsetX: 0.25,
      imageOffsetY: 0.5,
    })
    expect(
      panPhoto({ ...frame, pixelWidth: 1000, pixelHeight: 2000 }, 10, -5)
    ).toEqual({
      imageOffsetX: 0.5,
      imageOffsetY: 0.75,
    })
  })

  it("확대하면 양 축을 옮길 수 있고 offset을 0~1로 제한한다", () => {
    const enlarged = { ...frame, imageScale: 2 }

    expect(panPhoto(enlarged, 15, -5)).toEqual({
      imageOffsetX: 0.25,
      imageOffsetY: 0.75,
    })
    expect(panPhoto(enlarged, 1000, -1000)).toEqual({
      imageOffsetX: 0,
      imageOffsetY: 1,
    })
    expect(panPhoto(enlarged, -1000, 1000)).toEqual({
      imageOffsetX: 1,
      imageOffsetY: 0,
    })
  })

  it.each([0, 30, 90, -120, 180])(
    "%s도 회전과 반전을 역변환한다",
    (rotation) => {
      for (const flipX of [false, true]) {
        for (const flipY of [false, true]) {
          const rad = (rotation * Math.PI) / 180
          const localX = 15 * (flipX ? -1 : 1)
          const localY = -5 * (flipY ? -1 : 1)
          const result = panPhoto(
            { ...frame, imageScale: 2, rotation, flipX, flipY },
            localX * Math.cos(rad) - localY * Math.sin(rad),
            localX * Math.sin(rad) + localY * Math.cos(rad)
          )

          expect(result.imageOffsetX).toBeCloseTo(0.25)
          expect(result.imageOffsetY).toBeCloseTo(0.75)
        }
      }
    }
  )

  it("원본 크기가 없는 옛 문서는 상자 비율을 쓰고 현재 offset에서 이동한다", () => {
    const result = panPhoto(
      {
        ...frame,
        pixelWidth: undefined,
        pixelHeight: undefined,
        imageScale: 2,
        imageOffsetX: 0.8,
        imageOffsetY: 0.2,
      },
      4,
      -4
    )

    expect(result.imageOffsetX).toBeCloseTo(0.6)
    expect(result.imageOffsetY).toBeCloseTo(0.4)
    expect(
      panPhoto(
        { ...frame, pixelWidth: undefined, pixelHeight: undefined },
        100,
        100
      )
    ).toEqual({ imageOffsetX: 0.5, imageOffsetY: 0.5 })
  })
})

it("옛 도형 사진의 실제 위치를 유지한 채 cover offset으로 전환한다", () => {
  const legacy: Layer = {
    ...photo,
    type: "frame",
    width: 20,
    height: 20,
    imageScale: 2,
    imageOffsetX: 1,
    imageOffsetY: 0,
  }
  const result = photoEditOffsets(legacy)

  expect(result.imageOffsetMode).toBe("cover")
  expect(result.imageOffsetX).toBeCloseTo(2 / 3)
  expect(result.imageOffsetY).toBe(0)
  expect(photoEditOffsets({ ...legacy, ...result })).toEqual(result)
})

describe("crop이 남은 도형 사진", () => {
  const cropped: Layer = {
    ...photo,
    type: "frame",
    width: 20,
    height: 20,
    crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
  }

  it.each([0, 90])(
    "%s도 회전과 반전을 거쳐 crop을 실제 이동한다",
    (rotation) => {
      for (const flipX of [false, true]) {
        for (const flipY of [false, true]) {
          const rad = (rotation * Math.PI) / 180
          const dx = 5 * (flipX ? -1 : 1)
          const dy = -5 * (flipY ? -1 : 1)
          const result = panPhoto(
            { ...cropped, rotation, flipX, flipY },
            dx * Math.cos(rad) - dy * Math.sin(rad),
            dx * Math.sin(rad) + dy * Math.cos(rad)
          )

          expect(result.crop?.x).toBeCloseTo(0.125)
          expect(result.crop?.y).toBeCloseTo(0.375)
          expect(result.crop?.w).toBe(0.5)
          expect(result.crop?.h).toBe(0.5)
        }
      }
    }
  )

  it("crop 범위 끝에서 제한하고 여유 없는 축은 움직이지 않는다", () => {
    expect(panPhoto(cropped, 1000, -1000).crop).toEqual({
      x: 0,
      y: 0.5,
      w: 0.5,
      h: 0.5,
    })
    expect(panPhoto(cropped, -1000, 1000).crop).toEqual({
      x: 0.5,
      y: 0,
      w: 0.5,
      h: 0.5,
    })
    expect(
      panPhoto({ ...cropped, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } }, 5, 5).crop
    ).toEqual({ x: 0.125, y: 0, w: 0.5, h: 1 })
  })

  it("확대는 crop 중심을 유지하고 축소는 원본 경계에서 제한한다", () => {
    const zoomed = { ...cropped, ...scalePhoto(cropped, 2) }

    expect(zoomed.crop).toEqual({ x: 0.375, y: 0.375, w: 0.25, h: 0.25 })
    expect(scalePhoto(zoomed, 1).crop).toEqual(cropped.crop)
    expect(
      scalePhoto(
        { ...cropped, imageScale: 3, crop: { x: 0.2, y: 0, w: 0.5, h: 1 } },
        1
      ).crop
    ).toEqual({ x: 0.2, y: 0, w: 0.5, h: 1 })
    expect(zoomed.imageOffsetMode).toBe("cover")
  })
})

it.each(["frame", "rect"] as const)(
  "옛 %s의 확대는 기존 배치에서 offset을 환산한다",
  (type) => {
    const result = scalePhoto(
      {
        ...photo,
        type,
        width: 20,
        imageScale: 2,
        imageOffsetX: 1,
        imageOffsetY: 0,
      },
      3
    )

    expect(result.imageOffsetMode).toBe("cover")
    expect(result.imageScale).toBe(3)
    expect(result.imageOffsetX).toBeCloseTo(2 / 3)
    expect(result.imageOffsetY).toBe(0)
  }
)

describe("fitScale", () => {
  it("PC 여백은 지금 계산과 같다", () => {
    expect(
      fitScale(
        { width: 800, height: 600 },
        { widthMm: 90, heightMm: 50 },
        FIT_MARGIN
      )
    ).toBeCloseTo(620 / 90)
  })

  it("좁은 화면은 좌우 여백 없이 폭을 채운다", () => {
    expect(
      fitScale(
        { width: 326, height: 500 },
        { widthMm: 90, heightMm: 50 },
        COMPACT_FIT_MARGIN
      )
    ).toBeCloseTo(326 / 90)
  })

  it("세로가 더 좁으면 세로에 맞춘다", () => {
    expect(
      fitScale(
        { width: 326, height: 200 },
        { widthMm: 50, heightMm: 90 },
        COMPACT_FIT_MARGIN
      )
    ).toBeCloseTo(184 / 90)
  })

  it("영역이 없어도 0.01 아래로 가지 않는다", () => {
    expect(
      fitScale(
        { width: 0, height: 0 },
        { widthMm: 90, heightMm: 50 },
        FIT_MARGIN
      )
    ).toBe(0.01)
  })
})

describe("두 손가락 확대", () => {
  it("두 손가락 사이가 두 배가 되면 배율도 두 배다", () => {
    expect(pinchZoom({ zoom: 1, distance: 100 }, 200)).toBe(2)
  })
  it("배율은 10%~800% 를 넘지 않는다", () => {
    expect(pinchZoom({ zoom: 4, distance: 100 }, 1000)).toBe(8)
    expect(pinchZoom({ zoom: 0.2, distance: 100 }, 10)).toBe(0.1)
  })
  it("두 손가락 사이 거리와 가운데를 잰다", () => {
    expect(touchDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5)
    expect(touchMidpoint({ x: 0, y: 10 }, { x: 4, y: 20 })).toEqual({
      x: 2,
      y: 15,
    })
  })
  it("가운데 아래 지점이 손가락 가운데에 남도록 스크롤한다", () => {
    expect(
      anchoredScroll(
        { u: 0.5, v: 0.5 },
        { x: 100, y: 50 },
        { width: 400, height: 200 },
        { x: 300, y: 300 }
      )
    ).toEqual({ left: 400, top: 350 })
  })
  it("모바일 손잡이 터치 반경은 22px, 작은 요소는 1/3 로 줄고 12px 아래로는 안 간다", () => {
    expect(handleHitRadius(false, { width: 300, height: 300 })).toBe(12)
    expect(handleHitRadius(true, { width: 300, height: 300 })).toBe(22)
    expect(handleHitRadius(true, { width: 45, height: 300 })).toBe(15)
    expect(handleHitRadius(true, { width: 20, height: 20 })).toBe(12)
  })
})
