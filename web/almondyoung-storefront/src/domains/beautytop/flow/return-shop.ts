export const RETURN_SHOP_KEY = "beautytop:return-shop"

export function rememberReturnShop(
  storage: Pick<Storage, "setItem">,
  shopId: number
): void {
  storage.setItem(RETURN_SHOP_KEY, String(shopId))
}

export function takeReturnShop(
  storage: Pick<Storage, "getItem" | "removeItem">
): number | null {
  const value = storage.getItem(RETURN_SHOP_KEY)
  storage.removeItem(RETURN_SHOP_KEY)
  if (!value || !/^\d{1,10}$/.test(value)) return null

  const id = Number(value)

  return id > 0 ? id : null
}
