import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import { bySortOrder } from './option-values';

type Example = { name: string; values: string };

const EXAMPLES: Example[] = [
  { name: '색상', values: '레드' },
  { name: '사이즈', values: 'S, M, L' },
  { name: '구성', values: '1개입, 10개입' },
];

const DIGITS_WITHOUT_BATCHIM = '2459';

export function withObject(word: string): string {
  const last = word.trim().slice(-1);
  const syllable = last.charCodeAt(0) - 0xac00;

  if (syllable >= 0 && syllable <= 11171) {
    return `${word}${syllable % 28 === 0 ? '를' : '을'}`;
  }

  if (/\d/.test(last)) {
    return `${word}${DIGITS_WITHOUT_BATCHIM.includes(last) ? '를' : '을'}`;
  }

  return `${word}을(를)`;
}

export function namesOfGroups(groups: ProductOptionGroupFormRow[]): string[] {
  return groups.map((group) => group.displayName.trim());
}

export function findExample(
  names: string[],
  index: number
): Example | undefined {
  if (names[index]) {
    return EXAMPLES.find((example) => example.name === names[index]);
  }

  const unnamedBefore = names.slice(0, index).filter((name) => !name).length;

  return EXAMPLES.filter((example) => !names.includes(example.name))[
    unnamedBefore
  ];
}

export function describeCombination(
  groups: ProductOptionGroupFormRow[]
): string | null {
  const filled = groups.filter((group) => group.values.length > 0);
  const empty = groups.findIndex((group) => group.values.length === 0);

  if (groups.length < 2 || filled.length === 0) {
    return null;
  }

  if (empty < 0) {
    const sizes = groups.map(
      (group) =>
        `${group.displayName.trim() || '옵션'} ${group.values.length}개`
    );
    const total = groups.reduce((all, group) => all * group.values.length, 1);

    return `${sizes.join(' × ')}라서 옵션이 모두 ${total}개예요.`;
  }

  const [first] = [...filled[0].values].sort(bySortOrder);
  const example = findExample(namesOfGroups(groups), empty);
  const next = example?.values.split(',')[0] ?? '새 값';

  return `값을 넣으면 옵션이 이렇게 나뉘어요. 예: ${first.displayName} / ${next}`;
}
