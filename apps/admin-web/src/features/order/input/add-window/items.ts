import type { ManualOrderLineInput } from '../lib/manual-order';
import type { OrderPrefillLine } from '../lib/prefill-from-order';

/** 오른쪽 상품 칸 하나 */
export type AddItem = {
  id: string;
  variantId: string;
  name: string;
  optionText: string;
  quantity: string;
  amount: string;
  /** 수량을 바꾸면 금액을 다시 계산하는 단가. 모르면 null */
  unitPrice: number | null;
};

export type AddItemPick = Pick<AddItem, 'variantId' | 'name' | 'optionText'> & {
  price: number | null;
  quantity?: number;
  masterId?: string;
};

const digits = (value: string) => value.replace(/[^\d]/g, '');

const numberOf = (value: string) => (value === '' ? null : Number(value));

export const newItem = (): AddItem => ({
  id: crypto.randomUUID(),
  variantId: '',
  name: '',
  optionText: '',
  quantity: '',
  amount: '',
  unitPrice: null,
});

export function itemOfLine(
  line: OrderPrefillLine,
  optionText: string
): AddItem {
  return {
    ...newItem(),
    variantId: line.variantId,
    name: line.name,
    optionText,
    quantity: String(line.quantity),
    amount: line.amount === null ? '' : String(line.amount),
    unitPrice: line.amount === null ? null : line.amount / line.quantity,
  };
}

export const isEmptyItem = (item: AddItem) =>
  !item.variantId && !item.quantity && !item.amount;

export function withQuantity(item: AddItem, value: string): AddItem {
  const quantity = digits(value);

  return {
    ...item,
    quantity,
    amount:
      item.unitPrice === null
        ? item.amount
        : String(Math.round(item.unitPrice * Number(quantity))),
  };
}

export const withAmount = (item: AddItem, value: string): AddItem => ({
  ...item,
  amount: digits(value),
  unitPrice: null,
});

export function withPick(item: AddItem, pick: AddItemPick): AddItem {
  const quantity = pick.quantity ? String(pick.quantity) : item.quantity || '1';

  return {
    ...item,
    variantId: pick.variantId,
    name: pick.name,
    optionText: pick.optionText,
    quantity,
    amount: pick.price === null ? '' : String(pick.price * Number(quantity)),
    unitPrice: pick.price,
  };
}

/** 여러 개를 한 번에. 이미 담긴 품목은 건너뛰고 빈 칸부터 채운다 */
export function appendPicks(items: AddItem[], picks: AddItemPick[]): AddItem[] {
  return picks.reduce((list, pick) => {
    if (list.some((item) => item.variantId === pick.variantId)) {
      return list;
    }

    const empty = list.findIndex(isEmptyItem);

    return empty === -1
      ? [...list, withPick(newItem(), pick)]
      : list.map((item, i) => (i === empty ? withPick(item, pick) : item));
  }, items);
}

export function manualLinesOf(items: AddItem[]): ManualOrderLineInput[] {
  return items
    .filter((item) => !isEmptyItem(item))
    .map((item) => {
      const quantity = Number(item.quantity);
      const amount = numberOf(item.amount);
      const labelled =
        !item.optionText ||
        item.optionText === item.name ||
        item.name.endsWith(` / ${item.optionText}`);

      return {
        variantId: item.variantId || undefined,
        label: labelled ? item.name : `${item.name} / ${item.optionText}`,
        quantity,
        // 금액이 수량으로 나눠떨어지지 않으면 단가는 내림하고 줄 금액을 그대로 둔다
        unitPrice:
          amount === null
            ? null
            : quantity > 0
              ? Math.floor(amount / quantity)
              : amount,
        ...(amount === null ? {} : { amount }),
      };
    });
}
