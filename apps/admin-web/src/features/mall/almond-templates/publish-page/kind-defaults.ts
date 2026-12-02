import type { PrintComboDto, PrintKind } from '@/lib/types/dto/print-catalog';
import { priceFor } from '../publish/publish-model';

export const PRICE_TIMES = [2, 2.5, 3] as const;
export type PriceTimes = (typeof PRICE_TIMES)[number];
export type PriceMethod = 'table' | PriceTimes;

// 가격표에 없는 조합은 이 배수로 채운다
export const TABLE_FALLBACK_TIMES: PriceTimes = 2.5;

const UNCOATED_250 = 22904;
const MATTE_250 = 22908;
const ONE_SIDE = 255;
const BOTH_SIDES = 256;

type PriceTable = Readonly<Record<string, number>>;

interface KindDefaults {
  shippingGroupCode: string | null;
  priceTableLabel: string | null;
  startMethod: PriceMethod;
  // 크기(짧은 변x긴 변 mm)마다 조합 키 → 판매가
  tables: Readonly<Record<string, PriceTable>>;
}

// 용지·면이 하나뿐인 종류는 수량만으로 값을 찾는다
const byQty = (prices: Record<number, number>): PriceTable =>
  Object.fromEntries(
    Object.entries(prices).map(([qty, price]) => [`*-*-${qty}`, price])
  );

// 2개는 1개 값의 1.8배다
const oneAndTwo = (one: number): PriceTable =>
  byQty({ 1: one, 2: Math.round(one * 1.8) });

const cardTable: PriceTable = {
  [`${UNCOATED_250}-${ONE_SIDE}-500`]: 12900,
  [`${UNCOATED_250}-${ONE_SIDE}-1000`]: 18900,
  [`${UNCOATED_250}-${BOTH_SIDES}-500`]: 15900,
  [`${UNCOATED_250}-${BOTH_SIDES}-1000`]: 24900,
  [`${MATTE_250}-${BOTH_SIDES}-500`]: 17900,
  [`${MATTE_250}-${BOTH_SIDES}-1000`]: 27900,
};

// 무코팅 단면이 기준이고 양면은 4,000원, 무광코팅은 3,000원을 더한다
const nailTable: PriceTable = Object.fromEntries(
  [UNCOATED_250, MATTE_250].flatMap((paper) =>
    [ONE_SIDE, BOTH_SIDES].flatMap((side) =>
      [
        [500, 19000],
        [1000, 29000],
      ].map(([qty, base]) => [
        `${paper}-${side}-${qty}`,
        base +
          (side === BOTH_SIDES ? 4000 : 0) +
          (paper === MATTE_250 ? 3000 : 0),
      ])
    )
  )
);

export const KIND_DEFAULTS: Record<PrintKind, KindDefaults> = {
  card: {
    shippingGroupCode: 'print-card',
    priceTableLabel: '명함 가격표',
    startMethod: 'table',
    tables: { '50x90': cardTable },
  },
  bizcard: {
    shippingGroupCode: 'print-card',
    priceTableLabel: '명함 가격표',
    startMethod: 'table',
    tables: { '50x90': cardTable },
  },
  nail: {
    shippingGroupCode: 'print-card',
    priceTableLabel: '네일팁 가격표',
    startMethod: 'table',
    tables: { '90x90': nailTable },
  },
  mini: {
    shippingGroupCode: 'print-mini',
    priceTableLabel: '미니배너 가격표',
    startMethod: 'table',
    tables: {
      '150x300': byQty({ 1: 15000, 2: 27000, 5: 59000 }),
      '180x420': byQty({ 1: 19000, 2: 34000, 5: 75000 }),
    },
  },
  pet: {
    shippingGroupCode: 'print-sign',
    priceTableLabel: '입간판·현수막 가격표',
    startMethod: 'table',
    tables: { '600x1800': byQty({ 1: 32000, 2: 59000, 3: 85000 }) },
  },
  window: {
    shippingGroupCode: 'print-sign',
    priceTableLabel: '입간판·현수막 가격표',
    startMethod: 'table',
    tables: {
      '600x600': oneAndTwo(19000),
      '800x800': oneAndTwo(22000),
      '1000x1000': oneAndTwo(25000),
    },
  },
  menu: {
    shippingGroupCode: 'print-board',
    priceTableLabel: '메뉴판 가격표',
    startMethod: 'table',
    tables: {
      '148x210': oneAndTwo(22000),
      '210x297': oneAndTwo(30000),
      '297x420': oneAndTwo(42000),
    },
  },
  leaflet: {
    shippingGroupCode: 'print-card',
    priceTableLabel: null,
    startMethod: 2,
    tables: {},
  },
  invitation: {
    shippingGroupCode: null,
    priceTableLabel: null,
    startMethod: TABLE_FALLBACK_TIMES,
    tables: {},
  },
};

const sizeKey = (size: { width: number; height: number }): string =>
  `${Math.min(size.width, size.height)}x${Math.max(size.width, size.height)}`;

export function priceTableLabel(kind: PrintKind): string | null {
  return KIND_DEFAULTS[kind].priceTableLabel;
}

export function startPriceMethod(kind: PrintKind): PriceMethod {
  return KIND_DEFAULTS[kind].startMethod;
}

export function defaultShippingGroupCode(kind: PrintKind): string | null {
  return KIND_DEFAULTS[kind].shippingGroupCode;
}

// 가격표의 판매가. 크기나 조합이 표에 없으면 null
export function tablePrice(
  kind: PrintKind,
  size: { width: number; height: number },
  combo: Pick<PrintComboDto, 'paperno' | 'colorno' | 'qty'>
): number | null {
  const table = KIND_DEFAULTS[kind].tables[sizeKey(size)];
  if (!table) return null;

  return (
    table[`${combo.paperno}-${combo.colorno}-${combo.qty}`] ??
    table[`*-*-${combo.qty}`] ??
    null
  );
}

// 부자재 없는 기본 조합의 판매가. 가격표에 없는 조합은 원가 2.5배로 채운다
export function basePriceFor(
  method: PriceMethod,
  kind: PrintKind,
  size: { width: number; height: number },
  combo: Pick<PrintComboDto, 'paperno' | 'colorno' | 'qty'>,
  cost: number
): number {
  if (method !== 'table') return priceFor(cost, method);

  return tablePrice(kind, size, combo) ?? priceFor(cost, TABLE_FALLBACK_TIMES);
}

export interface DetailBlock {
  title: string;
  note: string;
  tag: '직접 작성' | '자동' | '공통' | '견적으로 채움';
}

// 스토어프론트 상품 상세가 종류마다 실제로 그리는 것. 3D 는 paper.ts 의 PAPER_MODELS, 용지 비교는 macros,
// 장면 사진은 photo-mockup.ts 의 PRINT_SCENES, 상세 본문은 detailTemplateOf 와 같게 둔다
const MODEL_KINDS: readonly PrintKind[] = [
  'card',
  'bizcard',
  'nail',
  'mini',
  'pet',
  'menu',
];
const PAPER_COMPARE_KINDS: readonly PrintKind[] = ['card', 'bizcard', 'nail'];
const SCENE_KINDS: readonly PrintKind[] = ['window', 'menu'];
const DETAIL_KINDS: readonly PrintKind[] = [
  'card',
  'bizcard',
  'nail',
  'mini',
  'pet',
  'window',
  'menu',
  'leaflet',
];

export function detailBlocks(kind: PrintKind): DetailBlock[] {
  const blocks: DetailBlock[] = [];
  if (MODEL_KINDS.includes(kind)) {
    blocks.push({
      title: '3D 미리보기',
      note: '사진 칸에서 시안을 돌려 볼 수 있어요',
      tag: '자동',
    });
  }
  if (PAPER_COMPARE_KINDS.includes(kind)) {
    blocks.push({
      title: '용지 비교',
      note: '무코팅·무광코팅 질감을 나란히 보여 줘요',
      tag: '자동',
    });
  }

  if (!DETAIL_KINDS.includes(kind)) {
    blocks.push({
      title: '덧붙인 내용',
      note: '상세 본문에 들어가요',
      tag: '직접 작성',
    });
    blocks.push({
      title: '상품정보 표',
      note: '용지·크기·인쇄 방식',
      tag: '견적으로 채움',
    });

    return blocks;
  }

  const hero = SCENE_KINDS.includes(kind) ? '장면 사진' : '시안 이미지';
  blocks.push({ title: hero, note: '상세 맨 위에 들어가요', tag: '자동' });
  blocks.push({
    title: '덧붙인 내용',
    note: `${hero} 바로 아래에 들어가요`,
    tag: '직접 작성',
  });
  blocks.push({ title: '주문 3단계', note: '편집 · 인쇄 · 배송', tag: '자동' });
  blocks.push({
    title: '사양표 · 알아 두세요',
    note: '모든 템플릿 상품에 같이 들어가요',
    tag: '공통',
  });
  blocks.push({
    title: '상품정보 표',
    note: '용지·크기·인쇄 방식',
    tag: '견적으로 채움',
  });

  return blocks;
}
