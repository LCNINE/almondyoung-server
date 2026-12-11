export interface EligibilityLine {
  salesOrderId: string | null;
  fulfillmentMode: string | null;
  skuStockType: string;
  skuProfileId: string | null;
}

const WAREHOUSE_MODES: readonly string[] = ['in_house', '3pl'];

/**
 * 우리 창고에서 우리 손으로 싸는 상자인가. 자사(in_house)와 위탁(3pl) 둘 다 해당한다.
 * 한 상자 안의 모드는 하나여야 하고, 업체가 섞이지 않는 것은 같은 배송 프로필 조건이 지킨다(프로필은 업체마다 하나).
 */
export function linesShipFromWarehouse(lines: readonly EligibilityLine[], shippingProfileId: string | null): boolean {
  const modes = new Set(lines.map((line) => line.fulfillmentMode));

  return (
    modes.size === 1 &&
    lines.every(
      (line) =>
        line.salesOrderId !== null &&
        line.fulfillmentMode !== null &&
        WAREHOUSE_MODES.includes(line.fulfillmentMode) &&
        line.skuStockType !== 'drop_shipped' &&
        line.skuProfileId !== null &&
        line.skuProfileId === shippingProfileId,
    )
  );
}

/** 상자의 출고 모드를 프로필이 지원하는가. 자사 상자가 위탁 전용 프로필에 붙어 있으면 출고 계획에서 막히므로 합포장 대상에서도 뺀다. */
export function profileSupportsLines(
  modes: readonly string[] | null | undefined,
  lines: readonly EligibilityLine[],
): boolean {
  const mode = lines[0]?.fulfillmentMode;

  return Boolean(mode && modes?.includes(mode));
}

export function isEligibleWarehouseBox(
  lines: readonly EligibilityLine[],
  shippingProfileId: string | null,
  profileModes: ReadonlyMap<string, readonly string[]>,
): boolean {
  return Boolean(
    shippingProfileId &&
    linesShipFromWarehouse(lines, shippingProfileId) &&
    profileSupportsLines(profileModes.get(shippingProfileId), lines),
  );
}
