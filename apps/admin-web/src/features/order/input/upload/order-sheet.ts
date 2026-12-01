import type {
  ManualOrderColumnMapping,
  OrderColumn,
  ProductSource,
} from '@/lib/api/domains/orders/order-inputs.client';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { COLUMN_ORDER, columnIndex } from '../column-mapping/columns';
import { buildManualOrder } from '../lib/manual-order';
import type { SheetRow } from './read-sheet';

export const MAX_ROWS = 5000;
const MAX_SOURCE = 255;
export const MAX_ORDER_NO = 64;

export type OrderRow = Record<OrderColumn, string> & {
  rowNo: number;
  issues: string[];
};

export type SheetOrder = {
  /** 주문번호를 읽지 못한 행은 혼자 한 묶음이 된다 */
  key: string;
  orderNo: string;
  rows: OrderRow[];
  issues: string[];
};

export type ProductState =
  | { kind: 'ok'; variantId: string; label: string }
  | { kind: 'checking' }
  | { kind: 'need'; text: string };

export type JudgedRow = {
  row: OrderRow;
  product: ProductState;
  state: 'ok' | 'need' | 'bad' | 'checking' | 'wait';
  text: string;
};

export type JudgedOrder = SheetOrder & {
  judged: JudgedRow[];
  /** 모든 줄이 준비된 주문만 */
  payload: CreateSalesOrderDto | null;
};

const ERROR_VALUE =
  /^#(?:VALUE!|DIV\/0!|REF!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!)$/;

const SHARED: OrderColumn[] = [
  'recipientName',
  'recipientPhone',
  'postalCode',
  'roadAddress',
  'detailAddress',
  'deliveryNote',
  'buyerName',
  'buyerPhone',
  'orderDate',
];

const REQUIRED_TEXT: [OrderColumn, string][] = [
  ['orderNo', '주문번호 없음'],
  ['recipientName', '수령자 없음'],
  ['recipientPhone', '휴대폰 없음'],
  ['postalCode', '우편번호 없음'],
  ['roadAddress', '주소 없음'],
  ['productName', '상품명 없음'],
];

export const sourceOf = (row: OrderRow): ProductSource => ({
  sourceName: row.productName,
  sourceOption: row.optionName,
});

export const sourceKey = (source: ProductSource): string =>
  JSON.stringify([source.sourceName, source.sourceOption]);

/** 엑셀이 숫자로 바꾸며 지운 앞자리 0 */
const withPostalZero = (value: string) =>
  /^\d{4}$/.test(value) ? `0${value}` : value;

const withPhoneZero = (value: string) =>
  /^[1-9]\d{8,9}$/.test(value) || /^50\d{9}$/.test(value) ? `0${value}` : value;

const numberOf = (value: string): number | null => {
  const plain = value.replace(/[,\s원개₩\\]/g, '');

  return /^\d+(?:\.0+)?$/.test(plain) ? Number(plain) : null;
};

function dateOf(value: string): string | null {
  const match =
    /^(\d{4})[-./\s]*(\d{1,2})[-./\s]*(\d{1,2})(?:\D.*)?$/.exec(value) ?? null;

  if (!match) {
    return null;
  }

  const [, y, m, d] = match;
  const day = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const at = new Date(`${day}T00:00:00Z`);

  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day)
    ? day
    : null;
}

function readRow(
  sheetRow: SheetRow,
  mapping: ManualOrderColumnMapping,
  today: string
): OrderRow {
  const indexOf = (column: OrderColumn) => {
    const letter = mapping.columns[column];

    return letter ? columnIndex(letter) : -1;
  };
  const value = (column: OrderColumn) =>
    (sheetRow.cells[indexOf(column)] ?? '').trim();
  // 주문 전체에 병합한 수량과 금액을 줄마다 더하지 않는다
  const ownValue = (column: OrderColumn) =>
    sheetRow.copied.has(indexOf(column)) ? '' : value(column);
  const rawDate = value('orderDate');
  const orderDate = rawDate && dateOf(rawDate);
  const amountText = ownValue('amount');

  const row: OrderRow = {
    rowNo: sheetRow.rowNo,
    issues: [],
    orderNo: value('orderNo'),
    recipientName: value('recipientName'),
    recipientPhone: withPhoneZero(value('recipientPhone')),
    postalCode: withPostalZero(value('postalCode')),
    roadAddress: value('roadAddress'),
    detailAddress: value('detailAddress') || '없음',
    deliveryNote: value('deliveryNote'),
    productName: value('productName'),
    optionName: value('optionName'),
    quantity: ownValue('quantity'),
    amount: amountText || '0',
    buyerName: value('buyerName'),
    buyerPhone: withPhoneZero(value('buyerPhone')),
    orderDate: orderDate || '',
  };

  for (const [column, text] of REQUIRED_TEXT) {
    if (!row[column]) {
      row.issues.push(text);
    }
  }

  if (sheetRow.broken.has(indexOf('orderNo'))) {
    row.issues.unshift('주문번호가 지수로 바뀜');
    row.orderNo = '';
  }

  if (COLUMN_ORDER.some((column) => ERROR_VALUE.test(value(column)))) {
    row.issues.unshift('엑셀 오류 값 있음');
  }

  if (row.orderNo.length > MAX_ORDER_NO) {
    row.issues.push(`주문번호 ${MAX_ORDER_NO}자 초과`);
  }

  if (
    row.productName.length > MAX_SOURCE ||
    row.optionName.length > MAX_SOURCE
  ) {
    row.issues.push('상품명이 너무 김');
  }

  if ((numberOf(row.quantity) ?? 0) < 1) {
    row.issues.push('수량 확인 필요');
  }

  if (numberOf(row.amount) === null) {
    row.issues.push('금액 확인 필요');
  }

  if (rawDate && (!orderDate || orderDate > today)) {
    row.issues.push('주문일자 확인 필요');
  }

  return row;
}

/** 열 설정대로 주문을 읽어 주문번호로 묶는다 */
export function readOrders(
  sheet: SheetRow[],
  mapping: ManualOrderColumnMapping,
  today: string
): { orders: SheetOrder[]; problem: string | null } {
  const body = sheet.filter(
    (row) =>
      row.rowNo > mapping.headerRow &&
      COLUMN_ORDER.some((column) => {
        const letter = mapping.columns[column];

        return letter && row.cells[columnIndex(letter)]?.trim();
      })
  );

  if (body.length === 0) {
    return {
      orders: [],
      problem: '주문 행이 없습니다. 열 설정의 제목 줄과 열을 확인해 주세요.',
    };
  }

  if (body.length > MAX_ROWS) {
    return {
      orders: [],
      problem: `한 번에 ${MAX_ROWS.toLocaleString('ko-KR')}행까지 올릴 수 있습니다. 파일을 나눠 주세요.`,
    };
  }

  const orders = new Map<string, SheetOrder>();

  for (const sheetRow of body) {
    const row = readRow(sheetRow, mapping, today);
    const key = row.orderNo ? `no:${row.orderNo}` : `row:${row.rowNo}`;
    const order = orders.get(key);

    if (!order) {
      orders.set(key, { key, orderNo: row.orderNo, rows: [row], issues: [] });
      continue;
    }

    const first = order.rows[0];

    order.rows.push(row);

    if (SHARED.some((column) => row[column] !== first[column])) {
      order.issues.push(`${first.rowNo}행과 ${row.rowNo}행의 주문 정보가 다름`);
    }
  }

  return { orders: [...orders.values()], problem: null };
}

export function sourcesOf(orders: SheetOrder[]): ProductSource[] {
  const sources = orders
    .flatMap((order) => order.rows)
    .map(sourceOf)
    .filter(
      ({ sourceName, sourceOption }) =>
        sourceName !== '' &&
        sourceName.length <= MAX_SOURCE &&
        sourceOption.length <= MAX_SOURCE
    );

  return [
    ...new Map(sources.map((source) => [sourceKey(source), source])).values(),
  ];
}

export const orderNosOf = (orders: SheetOrder[]): string[] =>
  orders
    .map((order) => order.orderNo)
    .filter((orderNo) => orderNo !== '' && orderNo.length <= MAX_ORDER_NO);

/** 상품까지 맞춰 저장할 수 있는 주문을 가린다 */
export function judgeOrders(
  orders: SheetOrder[],
  options: {
    productOf: (source: ProductSource) => ProductState;
    vendorId: string;
    /** 파일에 주문일자가 없을 때 쓰는 날짜 */
    date: string;
    today: string;
  }
): JudgedOrder[] {
  return orders.map((order) => {
    const [first] = order.rows;
    const products = order.rows.map((row) => options.productOf(sourceOf(row)));
    const orderDate = first.orderDate || options.date;
    const built = buildManualOrder({
      orderNo: order.orderNo,
      buyer: { name: first.buyerName, phone: first.buyerPhone },
      recipient: {
        name: first.recipientName,
        phone: first.recipientPhone,
        postalCode: first.postalCode,
        roadAddress: first.roadAddress,
        detailAddress: first.detailAddress,
        deliveryNote: first.deliveryNote,
      },
      lines: order.rows.map((row, i) => {
        const product = products[i];
        const quantity = numberOf(row.quantity) ?? 0;
        const amount = numberOf(row.amount) ?? 0;

        return {
          variantId: product.kind === 'ok' ? product.variantId : undefined,
          label: product.kind === 'ok' ? product.label : row.productName,
          quantity,
          unitPrice: quantity > 0 ? Math.floor(amount / quantity) : amount,
          amount,
        };
      }),
      orderDate: orderDate === options.today ? undefined : orderDate,
      manualVendorId: options.vendorId,
    });
    const rowsReady = order.rows.every(
      (row, i) => row.issues.length === 0 && products[i].kind === 'ok'
    );
    const ready = rowsReady && order.issues.length === 0;
    const tooBig =
      ready && !built.payload ? (built.issues[0]?.message ?? '') : '';

    return {
      ...order,
      payload: ready ? built.payload : null,
      judged: order.rows.map((row, i): JudgedRow => {
        const product = products[i];
        const issue = row.issues[0] ?? order.issues[0] ?? tooBig;

        if (issue) {
          return { row, product, state: 'bad', text: issue };
        }

        if (product.kind === 'need') {
          return { row, product, state: 'need', text: product.text };
        }

        if (product.kind === 'checking') {
          return { row, product, state: 'checking', text: '상품 확인 중' };
        }

        return rowsReady
          ? { row, product, state: 'ok', text: '저장할 수 있음' }
          : {
              row,
              product,
              state: 'wait',
              text: '같은 주문의 다른 줄 확인 필요',
            };
      }),
    };
  });
}

export const amountOf = (row: OrderRow): number => numberOf(row.amount) ?? 0;
