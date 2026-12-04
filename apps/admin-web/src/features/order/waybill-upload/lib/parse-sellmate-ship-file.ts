// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import * as XLSX from 'xlsx';
import type { SellmateWaybillRow } from '@/lib/api/domains/orders/sellmate-waybills.client';

const NOT_SHIP_FILE = '셀메이트 발송파일이 아닙니다';

export type ParsedShipFile =
  | { ok: true; rows: SellmateWaybillRow[] }
  | { ok: false; message: string };

/** 셀메이트 4-4 «선택 웹 수동발송» 엑셀. 줄은 상품 단위라 (주문번호, 송장번호)로 묶어 첫 줄만 남긴다. */
export function parseSellmateShipFile(buf: ArrayBuffer): ParsedShipFile {
  let table: unknown[][];

  try {
    const book = XLSX.read(buf, { type: 'array' });
    const sheet = book.Sheets[book.SheetNames[0]];
    table = sheet
      ? XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: '',
          raw: true,
        })
      : [];
  } catch {
    return { ok: false, message: NOT_SHIP_FILE };
  }

  const header = (table[0] ?? []).map((cell) => String(cell).trim());
  const orderCol = header.indexOf('주문번호');
  const trackingCol = header.indexOf('송장번호');
  const carrierCol = header.indexOf('택배사');
  if (orderCol < 0 || trackingCol < 0 || carrierCol < 0)
    return { ok: false, message: NOT_SHIP_FILE };

  const seen = new Set<string>();
  const rows: SellmateWaybillRow[] = [];

  table.slice(1).forEach((cells, index) => {
    const orderNo = cellText(cells[orderCol]);
    const trackingNo = cellText(cells[trackingCol]);
    const carrier = cellText(cells[carrierCol]);
    if (!orderNo && !trackingNo) return;

    const key = `${orderNo}\u0000${trackingNo}`;
    if (seen.has(key)) return;

    seen.add(key);
    rows.push({ line: index + 2, orderNo, carrier, trackingNo });
  });

  return { ok: true, rows };
}

/** 숫자 셀은 표시 서식(5.37995E+11, 537995363920.00)이 아니라 값으로 읽는다 */
function cellText(value: unknown): string {
  if (typeof value === 'number')
    return Number.isInteger(value) ? value.toFixed(0) : String(value);

  return String(value ?? '').trim();
}
