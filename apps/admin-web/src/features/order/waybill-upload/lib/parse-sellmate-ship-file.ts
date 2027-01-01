// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import * as XLSX from 'xlsx';
import type {
  SellmateWaybillRow,
  SellmateWaybillRowItem,
} from '@/lib/api/domains/orders/sellmate-waybills.client';

const NOT_SHIP_FILE = '셀메이트 발송파일이 아닙니다';
const OPTION_HEADERS = ['상품옵션', '상품옵션2', '상품옵션3'];

export type ParsedShipFile =
  | { ok: true; rows: SellmateWaybillRow[] }
  | { ok: false; message: string };

/** 셀메이트 4-4 «선택 웹 수동발송» 엑셀. 줄은 상품 단위라 (주문번호, 송장번호)로 묶고 상품은 items 에 모은다. */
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

  const nameCol = header.indexOf('판매처상품명');
  const quantityCol = header.indexOf('수량');
  const optionCols = OPTION_HEADERS.map((name) => header.indexOf(name)).filter(
    (col) => col >= 0
  );

  const readItem = (cells: unknown[]): SellmateWaybillRowItem | null => {
    const productName = cellText(cells[nameCol]);
    const quantity = Number(cellText(cells[quantityCol]) || NaN);
    if (!productName || !Number.isInteger(quantity) || quantity < 1)
      return null;

    const option = optionCols
      .map((col) => cellText(cells[col]))
      .filter(Boolean)
      .join(' / ');

    return { productName, option, quantity };
  };

  const byWaybill = new Map<string, SellmateWaybillRow>();
  const rows: SellmateWaybillRow[] = [];

  table.slice(1).forEach((cells, index) => {
    const orderNo = cellText(cells[orderCol]);
    const trackingNo = cellText(cells[trackingCol]);
    const carrier = cellText(cells[carrierCol]);
    if (!orderNo && !trackingNo) return;

    const key = `${orderNo}\u0000${trackingNo}`;
    const item = readItem(cells);
    const first = byWaybill.get(key);

    if (first) {
      // 상품 한 줄이라도 못 읽으면 담긴 상품을 다 안다고 할 수 없다
      first.items = first.items && item ? [...first.items, item] : undefined;
      return;
    }

    const row: SellmateWaybillRow = {
      line: index + 2,
      orderNo,
      carrier,
      trackingNo,
      items: item ? [item] : undefined,
    };
    byWaybill.set(key, row);
    rows.push(row);
  });

  return { ok: true, rows };
}

/** 숫자 셀은 표시 서식(5.37995E+11, 537995363920.00)이 아니라 값으로 읽는다 */
function cellText(value: unknown): string {
  if (typeof value === 'number')
    return Number.isInteger(value) ? value.toFixed(0) : String(value);

  return String(value ?? '').trim();
}
