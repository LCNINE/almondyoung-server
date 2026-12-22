import { parseMoney } from '../../products-detail/components/general/basic-information-model';

export const MONEY_HINT = '0 이상의 정수만 넣어 주세요.';

export type PriceField = 'price' | 'membershipPrice';

export type PriceChange = Partial<Record<PriceField, number>>;

type Money = { ok: true; value: number | null } | { ok: false };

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

export function readMoney(input: string): Money {
  const text = input.trim();

  if (text === '') {
    return { ok: true, value: null };
  }

  const value = /^\d[\d,]*$/.test(text) ? parseMoney(text) : null;

  return value === null ? { ok: false } : { ok: true, value };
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
      const money = readMoney(cell);

      if (!money.ok) {
        return {
          ok: false,
          reason: `${cell.trim()} 때문에 아무것도 넣지 않았어요. ${MONEY_HINT}`,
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
