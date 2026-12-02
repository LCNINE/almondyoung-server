import {
  REQUIRED_ORDER_COLUMNS,
  type ManualOrderColumnMapping,
  type OrderColumn,
} from '@/lib/api/domains/orders/order-inputs.client';
import type { SheetRow } from '../upload/read-sheet';

export const ORDER_COLUMN_LABEL: Record<OrderColumn, string> = {
  orderNo: '주문번호',
  recipientName: '수령자',
  recipientPhone: '휴대폰',
  postalCode: '우편번호',
  roadAddress: '주소',
  detailAddress: '주소2',
  deliveryNote: '배송메시지',
  productName: '상품명',
  optionName: '옵션',
  quantity: '수량',
  amount: '금액',
  orderDate: '주문일자',
  buyerName: '주문자',
  buyerPhone: '주문자휴대폰',
};

export const COLUMN_ORDER: OrderColumn[] = [
  'orderNo',
  'recipientName',
  'recipientPhone',
  'postalCode',
  'roadAddress',
  'detailAddress',
  'deliveryNote',
  'productName',
  'optionName',
  'quantity',
  'amount',
  'orderDate',
  'buyerName',
  'buyerPhone',
];

// 먼저 적은 별칭이 이긴다
const ALIASES: Record<OrderColumn, string[]> = {
  orderNo: ['주문번호', '판매처주문번호', '쇼핑몰주문번호', '오더번호'],
  recipientName: [
    '수령자',
    '수령인',
    '받는분',
    '받는사람',
    '수취인',
    '수취인명',
    '수령자명',
    '수령인명',
    '받는분성명',
    '받는분이름',
    '수취인이름',
  ],
  recipientPhone: [
    '수령자휴대폰',
    '수령인휴대폰',
    '수취인휴대폰',
    '받는분휴대폰',
    '수령자연락처',
    '수령인연락처',
    '수취인연락처',
    '수취인연락처1',
    '받는분연락처',
    '받는분전화번호',
    '수취인전화번호',
    '수령자전화번호',
    '수령인전화번호',
    '휴대폰',
    '휴대폰번호',
    '핸드폰',
    '연락처',
    '전화번호',
  ],
  postalCode: [
    '우편번호',
    '수취인우편번호',
    '받는분우편번호',
    '배송지우편번호',
  ],
  roadAddress: [
    '주소',
    '배송지',
    '배송지주소',
    '수령자주소',
    '수령인주소',
    '수취인주소',
    '받는분주소',
    '기본주소',
    '통합배송지',
    '주소1',
  ],
  detailAddress: ['주소2', '상세주소', '상세배송지', '나머지주소'],
  deliveryNote: [
    '배송메시지',
    '배송메세지',
    '배송메모',
    '배송요청사항',
    '요청사항',
    '상세요구사항',
  ],
  productName: ['상품명', '판매처상품명', '제품명', '품명', '품목명'],
  optionName: ['옵션', '옵션명', '상품옵션', '옵션정보', '선택사항'],
  quantity: ['수량', '주문수량', '구매수량'],
  amount: ['금액', '상품금액', '합계금액', '판매금액', '주문금액', '공급금액'],
  orderDate: ['주문일자', '주문일', '주문일시'],
  buyerName: ['주문자', '주문자명', '주문인', '구매자', '구매자명'],
  buyerPhone: [
    '주문자휴대폰',
    '주문자연락처',
    '주문자전화번호',
    '구매자연락처',
    '구매자전화번호',
  ],
};

export type DraftColumns = Partial<Record<OrderColumn, string>>;

export function columnLetter(index: number): string {
  const high = Math.floor(index / 26);

  return `${high > 0 ? String.fromCharCode(64 + high) : ''}${String.fromCharCode(65 + (index % 26))}`;
}

export const columnIndex = (letter: string): number =>
  [...letter].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1;

const normalized = (title: string) =>
  title.replace(/[\s*()[\]_\-/.:·]/g, '').toLowerCase();

/** 제목 줄에서 아는 이름을 찾아 열을 채운다. 한 열은 한 번만 쓴다 */
export function guessColumns(titles: string[]): DraftColumns {
  const names = titles.map(normalized);
  const used = new Set<number>();
  const found: DraftColumns = {};

  for (const column of COLUMN_ORDER) {
    const at = ALIASES[column]
      .map((alias) => names.findIndex((n, i) => n === alias && !used.has(i)))
      .find((index) => index >= 0);

    if (at !== undefined) {
      used.add(at);
      found[column] = columnLetter(at);
    }
  }

  return found;
}

/** 제목 줄과 그 아래 첫 내용 줄 */
export function sampleOf(
  rows: SheetRow[],
  headerRow: number
): { titles: string[]; values: string[] } {
  const titleRow = headerRow || 1;

  return {
    titles: rows.find((row) => row.rowNo === titleRow)?.cells ?? [],
    values: rows.find((row) => row.rowNo > headerRow)?.cells ?? [],
  };
}

export const isRequiredColumn = (column: OrderColumn): boolean =>
  REQUIRED_ORDER_COLUMNS.some((required) => required === column);

/** 저장할 열 설정. 필수 열이 비면 null */
export function mappingOf(
  headerRow: number,
  draft: DraftColumns
): ManualOrderColumnMapping | null {
  const {
    orderNo,
    recipientName,
    recipientPhone,
    postalCode,
    roadAddress,
    productName,
    quantity,
  } = draft;

  if (
    !orderNo ||
    !recipientName ||
    !recipientPhone ||
    !postalCode ||
    !roadAddress ||
    !productName ||
    !quantity
  ) {
    return null;
  }

  const filled = Object.fromEntries(
    Object.entries(draft).filter(([, letter]) => letter)
  );

  return {
    headerRow,
    columns: {
      ...filled,
      orderNo,
      recipientName,
      recipientPhone,
      postalCode,
      roadAddress,
      productName,
      quantity,
    },
  };
}
