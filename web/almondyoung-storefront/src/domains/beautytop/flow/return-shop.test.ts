import { describe, expect, it } from "vitest"
import {
  rememberReturnShop,
  RETURN_SHOP_KEY,
  takeReturnShop,
} from "./return-shop"

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))

  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

describe("return shop", () => {
  it("round-trips and clears", () => {
    const s = memoryStorage()
    rememberReturnShop(s, 14187)
    expect(takeReturnShop(s)).toBe(14187)
    expect(takeReturnShop(s)).toBeNull()
  })

  it("rejects junk and still clears it", () => {
    for (const junk of ["1;alert(1)", "0", "-3", "1.5", "12345678901"]) {
      const s = memoryStorage({ [RETURN_SHOP_KEY]: junk })
      expect(takeReturnShop(s)).toBeNull()
      expect(s.getItem(RETURN_SHOP_KEY)).toBeNull()
    }
  })
})
