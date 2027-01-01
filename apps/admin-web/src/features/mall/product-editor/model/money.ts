import { parseMoney } from '../../products-detail/components/general/basic-information-model';

export const PRICE_HINT = '1 이상의 정수만 넣어 주세요.';

export const COMMA_HINT = '쉼표 자리가 맞지 않아요.';

export const ZERO_HINT =
  '0원은 넣을 수 없어요. 가격을 없애려면 표의 칸을 비워 주세요.';

const MONEY_FORM = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;

const UNFINISHED_MONEY = /^\d{1,3}(?:,\d{3})*,\d{0,2}$/;

const WON_BEFORE = /^[\u20A9\uFFE6]\s*(?=[\d,]*$)/;

const WON_AFTER = /(?<=\d)\s*원$/;

const UNFINISHED_WON = /(?<=\d)\s*[ㅇ우워]$/;

export type PriceField = 'price' | 'membershipPrice';

export type PriceChange = Partial<Record<PriceField, number>>;

type Money = { ok: true; value: number | null } | { ok: false };

type Price = { ok: true; value: number | null } | { ok: false; reason: string };

type PastedPrices =
  | { ok: true; lines: PriceChange[] }
  | { ok: false; reason: string };

const PASTE_FIELDS: Record<PriceField, PriceField[]> = {
  price: ['price', 'membershipPrice'],
  membershipPrice: ['membershipPrice'],
};

const TOO_WIDE: Record<PriceField, string> = {
  price:
    '판매가와 멤버십가 두 열까지만 붙여넣을 수 있어요. 아무것도 넣지 않았어요.',
  membershipPrice:
    '멤버십가 칸에는 한 열만 붙여넣을 수 있어요. 아무것도 넣지 않았어요.',
};

export function stripWon(input: string): string {
  const text = input.trim();
  const amount = text.replace(WON_BEFORE, '');

  return amount === text ? text.replace(WON_AFTER, '') : amount;
}

export function readMoney(input: string): Money {
  const text = stripWon(input);

  if (text === '' && input.trim() !== '') {
    return { ok: false };
  }

  if (text === '') {
    return { ok: true, value: null };
  }

  const value = MONEY_FORM.test(text) ? parseMoney(text) : null;

  return value !== null && Number.isSafeInteger(value)
    ? { ok: true, value }
    : { ok: false };
}

export function canTypeMoney(input: string): boolean {
  const text = stripWon(input).replace(UNFINISHED_WON, '');

  return /^(?:\d[\d,]*)?$/.test(text);
}

export function isUnfinishedMoney(input: string): boolean {
  const text = stripWon(input);

  return (
    UNFINISHED_MONEY.test(text) ||
    (UNFINISHED_WON.test(text) && canTypeMoney(text)) ||
    (text === '' && input.trim() !== '')
  );
}

export function readPrice(input: string): Price {
  const money = readMoney(input);

  if (!money.ok) {
    const isGrouped = input.includes(',') && canTypeMoney(input);

    return { ok: false, reason: isGrouped ? COMMA_HINT : PRICE_HINT };
  }

  return money.value === 0 ? { ok: false, reason: ZERO_HINT } : money;
}

export function readPastedPrices(
  text: string,
  field: PriceField
): PastedPrices {
  const fields = PASTE_FIELDS[field];
  const lines: PriceChange[] = [];

  for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const cells = line.split('\t');
    const change: PriceChange = {};

    if (cells.slice(fields.length).some((cell) => cell.trim())) {
      return { ok: false, reason: TOO_WIDE[field] };
    }

    for (const [index, cell] of cells.slice(0, fields.length).entries()) {
      const money = readPrice(cell);

      if (!money.ok) {
        return {
          ok: false,
          reason: `${cell.trim()} 때문에 아무것도 넣지 않았어요. ${money.reason}`,
        };
      }

      if (money.value !== null) {
        change[fields[index]] = money.value;
      }
    }

    lines.push(change);
  }

  return { ok: true, lines };
}
