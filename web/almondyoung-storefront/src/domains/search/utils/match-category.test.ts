import { describe, expect, it } from "vitest"
import { matchCategoriesForQuery } from "./match-category"

const TREE = [
  {
    id: "r1",
    name: "속눈썹펌",
    handle: "lash-perm",
    category_children: [
      { id: "c1", name: "펌제", handle: "perm" },
      { id: "c2", name: "핀셋", handle: "tweezer-a" },
      { id: "c3", name: "립 브러쉬", handle: "lip-brush" },
      { id: "c6", name: "젤", handle: "gel" },
    ],
  },
  {
    id: "r2",
    name: "부자재",
    handle: "supplies",
    category_children: [
      { id: "c4", name: "핀셋", handle: "tweezer-b" },
      { id: "c5", name: "핀셋", handle: "tweezer-c" },
    ],
  },
  {
    id: "r3",
    name: "브랜드관",
    handle: "brands",
    category_children: [{ id: "b1", name: "펌제", handle: "brand-perm" }],
  },
  {
    id: "r4",
    name: "반영구",
    handle: "pmu",
    category_children: [{ id: "c7", name: "핀셋", handle: "tweezer-d" }],
  },
  {
    id: "r5",
    name: "왁싱",
    handle: "waxing",
    category_children: [{ id: "c8", name: "핀셋", handle: "tweezer-e" }],
  },
]
const EXCLUDE = ["brands"]
const ids = (queries: string[]) =>
  matchCategoriesForQuery(TREE, queries, EXCLUDE).map((m) => m.category.id)

describe("matchCategoriesForQuery", () => {
  it("통째로 같은 이름을 찾고 경로와 부모 이름을 준다", () => {
    expect(matchCategoriesForQuery(TREE, ["펌제"], EXCLUDE)).toEqual([
      {
        category: TREE[0].category_children![0],
        handlePath: ["lash-perm", "perm"],
        parentName: "속눈썹펌",
      },
    ])
  })

  it("공백·대소문자를 무시한다", () => {
    expect(ids(["립브러쉬"])).toEqual(["c3"])
    expect(ids([" 립  브러쉬 "])).toEqual(["c3"])
  })

  it("부분 일치는 안 한다", () => {
    expect(ids(["브러쉬"])).toEqual([])
    expect(ids(["속눈썹펌 펌제"])).toEqual([])
  })

  it("루트 카테고리는 parentName 이 null", () => {
    expect(matchCategoriesForQuery(TREE, ["부자재"], EXCLUDE)).toEqual([
      { category: TREE[1], handlePath: ["supplies"], parentName: null },
    ])
  })

  it("같은 이름이 여럿이면 트리 순서대로", () => {
    expect(ids(["핀셋"]).slice(0, 2)).toEqual(["c2", "c4"])
  })

  it("글자가 같은 카드는 하나만", () => {
    expect(ids(["핀셋"])).not.toContain("c5")
  })

  it("브랜드관 아래는 제외", () => {
    expect(ids(["펌제"])).not.toContain("b1")
    expect(ids(["브랜드관"])).toEqual([])
  })

  it("검색어 여러 개 중 하나라도 맞으면", () => {
    expect(ids(["펌재", "펌제"])).toEqual(["c1"])
  })

  it("최대 3개", () => {
    expect(ids(["핀셋"])).toEqual(["c2", "c4", "c7"])
  })

  it("2글자 미만 검색어는 안 맞춘다", () => {
    expect(ids(["젤"])).toEqual([])
  })

  it("빈 검색어는 건너뛴다", () => {
    expect(ids(["", "  "])).toEqual([])
  })
})
