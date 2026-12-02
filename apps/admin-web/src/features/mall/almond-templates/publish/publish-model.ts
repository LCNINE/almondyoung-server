import { z } from 'zod';
import type {
  PrintAccessoryAxisDto,
  PrintAccessoryChoiceDto,
  PrintComboDto,
  PrintKind,
  PrintOptionsDto,
} from '@/lib/types/dto/print-catalog';
import { PRINT_KINDS } from '@/lib/types/dto/print-catalog';

export const COMBO_LIMIT = 200;
export const TIMES_CHOICES = [2, 2.5, 3] as const;
export const DISCOUNT_CHOICES = [0, 5, 10] as const;
export type DiscountPct = (typeof DISCOUNT_CHOICES)[number];

export interface PickedAxes {
  papers: number[];
  colors: number[];
  qtys: number[];
}

export interface ComboLabels {
  paper: string;
  side: string;
  qty: string;
  extras?: { group: string; value: string }[];
}

export interface PublishRow {
  key: string;
  cost: number | null;
  price: number;
  memberPrice: number | null;
  on: boolean;
  labels?: ComboLabels;
}

// core 게시와 같이 축마다 서로 다른 표시 수를 곱한 격자 크기
export function gridSize(labels: ComboLabels[]): number {
  if (labels.length === 0) return 0;

  const extraAxes = labels[0].extras?.length ?? 0;
  let size =
    new Set(labels.map((l) => l.paper)).size *
    new Set(labels.map((l) => l.side)).size *
    new Set(labels.map((l) => l.qty)).size;
  for (let i = 0; i < extraAxes; i++) size *= new Set(labels.map((l) => l.extras?.[i]?.value ?? '')).size;

  return size;
}

export const NO_ACCESSORY = '없음';

const accessoryCount = (choice: PrintAccessoryChoiceDto, qty: number): number =>
  choice.qty === 'perBanner' ? qty : choice.qty;

// 부자재 축마다 없음과 선택지를 곱해, 기본 조합 하나를 부자재 조합 수만큼 늘린다.
// 기본 조합(부자재 없음)은 키가 그대로라 가격·견적·끈 상태를 이어받는다
export function withAccessories(list: PrintComboDto[], axes: PrintAccessoryAxisDto[]): PrintComboDto[] {
  let picks: PrintAccessoryChoiceDto[][] = [[]];
  for (const axis of axes) picks = picks.flatMap((pick) => [pick, ...axis.choices.map((choice) => [...pick, choice])]);

  return list.flatMap((combo) =>
    picks.map((pick) =>
      pick.length === 0
        ? combo
        : { ...combo, key: `${combo.key}+${pick.map((c) => c.key).join('+')}`, accessories: pick.map((c) => c.key) }
    )
  );
}

export const baseKey = (key: string): string => key.split('+')[0];

// 부자재 판매가 합계. 배너 판매가에 더한다(부자재는 원가 배수를 곱하지 않고 정해 둔 판매가로 판다)
export function accessoryPrice(combo: PrintComboDto, axes: PrintAccessoryAxisDto[]): number {
  const chosen = new Set(combo.accessories ?? []);

  return axes
    .flatMap((axis) => axis.choices)
    .filter((choice) => chosen.has(choice.key))
    .reduce((sum, choice) => sum + choice.unitPrice * accessoryCount(choice, combo.qty), 0);
}

export function accessoryLabels(
  combo: PrintComboDto,
  axes: PrintAccessoryAxisDto[]
): { group: string; value: string }[] {
  const chosen = new Set(combo.accessories ?? []);

  return axes.map((axis) => ({
    group: axis.group,
    value: axis.choices.find((choice) => chosen.has(choice.key))?.label ?? NO_ACCESSORY,
  }));
}

export const isValidPrice = (price: number): boolean => Number.isSafeInteger(price) && price >= 1;

// 견적 입력 전체(조합·후가공·크기)가 같을 때만 같은 견적으로 본다
export const quoteId = (combo: PrintComboDto, size: { width: number; height: number }): string =>
  `${combo.key}|awk:${combo.awk.join('.')}|${size.width}x${size.height}`;

export function isPrintKind(kind: string | null): kind is PrintKind {
  return PRINT_KINDS.some((k) => k === kind);
}

export function parseTemplateSize(size: string): { width: number; height: number } {
  const match = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(size.trim());
  if (!match) return { width: 0, height: 0 };

  return { width: Number(match[1]), height: Number(match[2]) };
}

export const comboKey = (paperno: number, colorno: number, qty: number): string => `${paperno}-${colorno}-${qty}`;

export function combos(
  picked: PickedAxes,
  awk: number[] = [],
  allows: (paperno: number, colorno: number, qty: number) => boolean = () => true
): PrintComboDto[] {
  const out: PrintComboDto[] = [];
  for (const paperno of picked.papers) {
    for (const colorno of picked.colors) {
      for (const qty of picked.qtys) {
        if (!allows(paperno, colorno, qty)) continue;

        out.push({ key: comboKey(paperno, colorno, qty), paperno, colorno, qty, awk: [...awk] });
      }
    }
  }

  return out;
}

// 조건 키(paperno:1|colorno:2, all)가 고른 용지·면과 맞는 수량 목록에 그 수량이 있는지
export function qtyAllowed(
  quantities: PrintOptionsDto['quantities'],
  paperno: number,
  colorno: number,
  qty: number
): boolean {
  if (quantities.length === 0) return true;

  const fits = quantities.filter((q) => {
    if (q.key === 'all') return true;

    return q.key.split('|').every((part) => {
      const [name, value] = part.split(':');
      if (name === 'paperno') return Number(value) === paperno;
      if (name === 'colorno') return Number(value) === colorno;

      return true;
    });
  });

  return fits.some((q) => q.values.includes(qty));
}

export function qtyChoices(quantities: PrintOptionsDto['quantities']): number[] {
  return [...new Set(quantities.flatMap((q) => q.values))].sort((a, b) => a - b);
}

export function defaultAwk(
  requiredAwk: PrintOptionsDto['requiredAwk'],
  forbiddenAwk: PrintOptionsDto['forbiddenAwk']
): number[] {
  const forbidden = new Set(forbiddenAwk.map((f) => f.jobno));
  const out: number[] = [];
  for (const group of requiredAwk) {
    const pick = forbidden.has(group.defaultJobno)
      ? group.options.find((o) => !forbidden.has(o.jobno))?.jobno
      : group.defaultJobno;
    if (pick !== undefined) out.push(pick);
  }

  return out;
}

const onCombos = (list: PrintComboDto[], off: readonly string[]): PrintComboDto[] => {
  const offSet = new Set(off);

  return list.filter((c) => !offSet.has(c.key));
};

// 판매할 조합의 견적 입력 전체가 바뀌면 달라지는 값이라 견적 요청의 계기가 된다
export function quoteSignature(
  list: PrintComboDto[],
  off: readonly string[],
  size: { width: number; height: number }
): string {
  return onCombos(list, off)
    .map((c) => quoteId(c, size))
    .join(',');
}

// 판매할 조합 중 아직 부르지 않은 것만, core 가 받는 크기로 나눠 요청한다
export function quoteBatches(
  list: PrintComboDto[],
  off: readonly string[],
  size: { width: number; height: number },
  requested: ReadonlySet<string>
): PrintComboDto[][] {
  const missing = onCombos(list, off).filter((c) => !requested.has(quoteId(c, size)));
  const batches: PrintComboDto[][] = [];
  for (let i = 0; i < missing.length; i += COMBO_LIMIT) batches.push(missing.slice(i, i + COMBO_LIMIT));

  return batches;
}

export function priceFor(cost: number, times: number): number {
  const raw = Math.round(cost * times * 1000) / 1000;

  return Math.ceil(raw / 100) * 100;
}

export function memberPriceFor(price: number, discountPct: DiscountPct): number {
  if (discountPct === 0) return price;

  return Math.floor((price * (100 - discountPct)) / 10000) * 100;
}

export function applyTimes(
  prices: Record<string, number>,
  edited: Set<string>,
  costs: Record<string, number>,
  times: number
): Record<string, number> {
  const next: Record<string, number> = { ...prices };
  for (const [key, cost] of Object.entries(costs)) {
    if (edited.has(key) && prices[key] !== undefined) continue;

    next[key] = priceFor(cost, times);
  }

  return next;
}

export function blockers(rows: PublishRow[], bleedMatches: boolean): string[] {
  const out: string[] = [];
  if (!bleedMatches) out.push('편집기 재단 여유가 와우프레스 작업 크기와 달라서 게시할 수 없어요');

  const on = rows.filter((r) => r.on);
  if (on.length === 0) {
    out.push('판매할 조합이 없어요');

    return out;
  }

  const labelled = on.flatMap((r) => (r.labels ? [r.labels] : []));
  const grid = labelled.length === on.length ? gridSize(labelled) : on.length;
  if (grid > COMBO_LIMIT) out.push(`조합은 ${COMBO_LIMIT}개까지 만들 수 있어요`);

  const badPrice = on.filter(
    (r) => r.cost !== null && (!isValidPrice(r.price) || (r.memberPrice !== null && !isValidPrice(r.memberPrice)))
  ).length;
  if (badPrice > 0) out.push(`가격을 1원 이상 정수로 적지 않은 조합이 ${badPrice}개 있어요`);

  const failed = on.filter((r) => r.cost === null).length;
  if (failed > 0) out.push(`견적을 불러오지 못한 조합이 ${failed}개 있어요`);

  const cheap = on.filter((r) => r.cost !== null && r.price <= r.cost).length;
  if (cheap > 0) out.push(`판매가가 원가보다 싸거나 같은 조합이 ${cheap}개 있어요`);

  const cheapMember = on.filter((r) => r.cost !== null && r.memberPrice !== null && r.memberPrice <= r.cost).length;
  if (cheapMember > 0) out.push(`멤버십가가 원가보다 싸거나 같은 조합이 ${cheapMember}개 있어요`);

  return out;
}

const draftSchema = z.object({
  step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  name: z.string(),
  description: z.string(),
  picked: z.object({ papers: z.array(z.number()), colors: z.array(z.number()), qtys: z.array(z.number()) }),
  times: z.number().min(1),
  discountPct: z.union([z.literal(0), z.literal(5), z.literal(10)]),
  edited: z.record(z.string(), z.unknown()),
  off: z.array(z.string()),
  // 상품은 만들었는데 템플릿 연결이 남은 경우, 다시 열면 연결만 다시 시도한다
  pendingMasterId: z.string().min(1).optional(),
});

export type PublishDraft = Omit<z.infer<typeof draftSchema>, 'edited'> & { edited: Record<string, number> };

export const draftKey = (templateId: string): string => `almond-publish-draft:${templateId}`;

export function loadDraft(templateId: string): PublishDraft | null {
  try {
    const raw = window.localStorage.getItem(draftKey(templateId));
    if (!raw) return null;

    const parsed = draftSchema.safeParse(JSON.parse(raw));

    if (!parsed.success) return null;

    // 직접 고친 가격 중 core 가 받지 않는 값(소수·0 이하)은 버린다
    const edited: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed.data.edited)) {
      if (typeof value === 'number' && isValidPrice(value)) edited[key] = value;
    }

    return { ...parsed.data, edited };
  } catch {
    return null;
  }
}

export function saveDraft(templateId: string, draft: PublishDraft): void {
  try {
    window.localStorage.setItem(draftKey(templateId), JSON.stringify(draft));
  } catch {
    // 저장소를 못 쓰면 임시 저장만 건너뛴다
  }
}

export function clearDraft(templateId: string): void {
  try {
    window.localStorage.removeItem(draftKey(templateId));
  } catch {
    // 저장소를 못 쓰면 지울 것도 없다
  }
}

const SHEET_KINDS: readonly PrintKind[] = ['card', 'bizcard', 'nail', 'invitation', 'leaflet'];

export function qtyLabel(kind: PrintKind, qty: number): string {
  const unit = SHEET_KINDS.includes(kind) ? '매' : '개';

  return `${qty.toLocaleString('ko-KR')}${unit}`;
}

export const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`;

// 뒷면이 있는 템플릿을 단면으로 팔면 와우프레스가 양단면 접수에러로 멈춘다
// ponytail: 와우프레스 색상 이름에 단면/양면이 들어 있어 이름으로 거른다. 이름 규칙이 바뀌면 colorinfo 의 면 수로 바꾼다
export function sidesFor<T extends { label: string }>(colors: T[], printsBack: boolean): T[] {
  return printsBack ? colors.filter((c) => !c.label.includes('단면')) : colors;
}
