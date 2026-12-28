/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  createRef,
  useCallback,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { StockPolicyDto } from '@/lib/types/dto/matching';
import { undoToast } from '../lib/undo-toast.fixture';
import { COMMA_HINT, ZERO_HINT } from '../model/money';
import type { EditorRow } from '../model/editor-row';
import {
  NO_OPTIONS,
  addGroup,
  addValues,
  renameValue,
  type Options,
} from '../model/option-edits';
import { setPhoto } from '../model/option-photos';
import { HELD_LIMIT_REASON } from '../lib/save-plan';
import { OptionTable, type OptionTableHandle } from './option-table';

const mockRendered = jest.fn();
const mockSearch = jest.fn();
const mockUpload = jest.fn();

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: (query: unknown) => mockSearch(query) },
}));

jest.mock('@/lib/api/domains/inventory/delivery-profiles.client', () => ({
  deliveryProfilesClient: { list: async () => [] },
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_IMAGE_CONTEXT_ID: 'product-image',
  isUploadRejection: () => false,
  uploadFileToFileService: (file: File) => mockUpload(file),
}));
jest.mock('@/lib/utils/image-crop', () => ({
  loadImage: async () => ({ naturalWidth: 100, naturalHeight: 100 }),
  cropImageToArea: async (file: File) => file,
}));
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));
jest.mock('@/components/ui/checkbox', () => ({
  Checkbox: (props: {
    'aria-label'?: string;
    checked?: boolean | 'indeterminate';
    onCheckedChange?: (checked: boolean) => void;
  }) => {
    mockRendered(props['aria-label']);

    return (
      <input
        type="checkbox"
        aria-label={props['aria-label']}
        checked={props.checked === true}
        onChange={(event) => props.onCheckedChange?.(event.target.checked)}
      />
    );
  },
}));

type TableProps = ComponentProps<typeof OptionTable>;

const openPricing = jest.fn();
const recheck = jest.fn();
const newSkus = {
  allowed: true,
  unknownKeys: new Set<string>(),
  create: jest.fn(),
  recheck,
};
let client: QueryClient;
const changed = jest.fn();
let current: EditorRow[];
let editOptions: (change: (options: Options) => Options) => void;
let table: RefObject<OptionTableHandle | null>;

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  URL.createObjectURL = () => 'blob:1';
  URL.revokeObjectURL = jest.fn();
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => jest.clearAllMocks());

afterEach(() => {
  cleanup();
  client.clear();
});

function optionsOf(
  names: string[],
  patch: (row: EditorRow, index: number) => EditorRow = (row) => row
): Options {
  const base = addGroup(NO_OPTIONS);
  const options = addValues(base, base.groups[0].clientId, names);

  return { ...options, rows: options.rows.map(patch) };
}

function count(length: number) {
  return Array.from({ length }, (_, index) => `값${index + 1}`);
}

function Harness({
  initial,
  ...props
}: { initial: Options } & Partial<TableProps>) {
  const [{ groups, gone }, setOptions] = useState(initial);
  const [rows, setRows] = useState(initial.rows);

  editOptions = (update) =>
    act(() => {
      const next = update({ groups, gone, rows: current });
      current = next.rows;
      setOptions(next);
      setRows(next.rows);
    });

  const change = useCallback((update: (rows: EditorRow[]) => EditorRow[]) => {
    changed();
    current = update(current);
    setRows(current);
  }, []);

  return (
    <OptionTable
      ref={table}
      productName="젤"
      newSkus={newSkus}
      groups={groups}
      rows={rows}
      priceAccess="edit"
      stockAccess="edit"
      countsStock
      readOnly={false}
      onChange={change}
      onOptionsChange={editOptions}
      onPhotoWorkChange={jest.fn()}
      onOpenPricing={openPricing}
      {...props}
    />
  );
}

function mount(initial: Options, props: Partial<TableProps> = {}) {
  current = initial.rows;
  table = createRef();

  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(<Harness initial={initial} {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function found(...names: string[]) {
  mockSearch.mockImplementation(async ({ q }: { q: string }) => ({
    items: names.map((name) => ({ id: name, name, code: `C-${name}` })),
    total: names.length,
    q,
  }));
}

function prices() {
  return current.map((row) => [row.price, row.membershipPrice]);
}

function paste(label: string, text: string) {
  return fireEvent.paste(screen.getByLabelText(label), {
    clipboardData: { getData: () => text },
  });
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function policy(patch: Partial<StockPolicyDto>): StockPolicyDto {
  return { preStockSellable: false, alwaysSellableZeroStock: false, ...patch };
}

describe('가격 칸', () => {
  it('두 열을 붙여넣으면 판매가와 멤버십가가 함께 채워지고 되돌릴 수 있다', () => {
    mount(optionsOf(['가', '나', '다'], (row) => ({ ...row, price: 1 })));
    paste('나 판매가', '1,800\t1,200\n2000\t1500\n');

    expect(prices()).toEqual([
      [1, null],
      [1800, 1200],
      [2000, 1500],
    ]);
    expect(changed).toHaveBeenCalledTimes(1);

    undoToast();

    expect(prices()).toEqual([
      [1, null],
      [1, null],
      [1, null],
    ]);
  });

  it('거르는 중에는 보이는 줄에만 들어간다', () => {
    mount(
      optionsOf(count(12), (row, index) => ({
        ...row,
        price: index % 2 === 0 ? 1000 : null,
      }))
    );
    fireEvent.click(screen.getByText('판매가 없음 6'));
    paste('값2 판매가', '10\n20\n30');

    expect(prices().map(([price]) => price)).toEqual([
      1000,
      10,
      1000,
      20,
      1000,
      30,
      1000,
      null,
      1000,
      null,
      1000,
      null,
    ]);
  });

  it('남는 줄은 넣지 않았다고 알려 준다', () => {
    mount(optionsOf(['가']));
    paste('가 판매가', '10\n20\n30');

    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '가격 1줄을 채웠어요. 옵션보다 많은 2줄은 넣지 않았어요.'
    );
  });

  it.each(['12.50', '-100'])('%s 는 넣지 않고 이유를 알려 준다', (bad) => {
    mount(optionsOf(['가', '나'], (row) => ({ ...row, price: 500 })));
    type('가 판매가', bad);

    expect(screen.getByRole('alert').textContent).toBe(
      '1 이상의 정수만 넣어 주세요.'
    );

    paste('가 판매가', `10\n${bad}`);

    expect(toast.error).toHaveBeenCalledWith(
      `${bad} 때문에 아무것도 넣지 않았어요. 1 이상의 정수만 넣어 주세요.`
    );
    expect(prices()).toEqual([
      [500, null],
      [500, null],
    ]);
    expect(changed).not.toHaveBeenCalled();
  });

  it('0원은 넣지 않고, 칸을 비우면 가격이 없어진다', () => {
    mount(optionsOf(['가'], (row) => ({ ...row, membershipPrice: 500 })));
    const input = screen.getByLabelText('가 멤버십가');
    fireEvent.focus(input);
    type('가 멤버십가', '0');

    expect(screen.getByRole('alert').textContent).toBe(ZERO_HINT);
    expect(changed).not.toHaveBeenCalled();

    fireEvent.blur(input);

    expect(input).toHaveProperty('value', '500');

    type('가 멤버십가', '');

    expect(prices()).toEqual([[null, null]]);
  });

  it('원 표시가 붙은 가격을 쓰거나 붙여넣을 수 있다', () => {
    mount(optionsOf(['가', '나']));
    const input = screen.getByLabelText('가 판매가');
    fireEvent.focus(input);

    for (const text of ['14000ㅇ', '14000우', '14000워', '14000원']) {
      type('가 판매가', text);

      expect(input).toHaveProperty('value', text);
      expect(screen.queryByRole('alert')).toBeNull();
    }

    fireEvent.blur(input);

    expect(input).toHaveProperty('value', '14,000');

    paste('가 판매가', '\u20A912,000\t10,000원\n\uFFE69,000');

    expect(prices()).toEqual([
      [12000, 10000],
      [9000, null],
    ]);
  });

  it('쉼표를 쓰는 도중에는 기다리고, 틀린 채로 나가면 처음 가격으로 돌아간다', () => {
    mount(optionsOf(['가'], (row) => ({ ...row, price: 500 })));
    const input = screen.getByLabelText('가 판매가');
    fireEvent.focus(input);

    for (const text of ['1', '1,', '1,8', '1,80']) {
      type('가 판매가', text);
    }

    expect(input).toHaveProperty('value', '1,80');
    expect(screen.queryByRole('alert')).toBeNull();

    type('가 판매가', '1,800');

    expect(current[0].price).toBe(1800);

    type('가 판매가', '1,80');
    fireEvent.blur(input);

    expect(current[0].price).toBe(500);
    expect(input).toHaveProperty('value', '500');
    expect(screen.getByRole('alert').textContent).toBe(COMMA_HINT);
  });

  it('붙여넣은 뒤 틀린 값을 쓰고 나가면 붙여넣은 가격으로 돌아간다', () => {
    mount(optionsOf(['가'], (row) => ({ ...row, price: 500 })));
    const input = screen.getByLabelText('가 판매가');
    fireEvent.focus(input);
    type('가 판매가', '600');
    paste('가 판매가', '1000\t800');
    type('가 판매가', '0');
    fireEvent.blur(input);

    expect(prices()).toEqual([[1000, 800]]);
    expect(input).toHaveProperty('value', '1,000');

    fireEvent.focus(input);
    undoToast();
    type('가 판매가', '7');
    type('가 판매가', '0');
    fireEvent.blur(input);

    expect(prices()).toEqual([[600, null]]);
  });

  it('쓴 가격과 같은 가격을 붙여넣어도 그 가격으로 돌아가고, 거절된 붙여넣기는 기준을 바꾸지 않는다', () => {
    mount(optionsOf(['가'], (row) => ({ ...row, price: 500 })));
    const input = screen.getByLabelText('가 판매가');
    fireEvent.focus(input);
    type('가 판매가', '700');
    paste('가 판매가', '1000\t0');
    type('가 판매가', '0');
    fireEvent.blur(input);

    expect(prices()).toEqual([[500, null]]);

    fireEvent.focus(input);
    type('가 판매가', '1000');
    paste('가 판매가', '1000\t800');
    type('가 판매가', '0');
    fireEvent.blur(input);

    expect(prices()).toEqual([[1000, 800]]);
  });

  it('쉼표가 있는 가격도 이어서 고칠 수 있다', () => {
    mount(optionsOf(['가'], (row) => ({ ...row, price: 1800 })));
    const input = screen.getByLabelText('가 판매가');

    expect(input).toHaveProperty('value', '1,800');

    fireEvent.focus(input);

    expect(input).toHaveProperty('value', '1800');
  });

  it('Enter 는 보이는 다음 줄의 같은 칸으로 간다', () => {
    mount(optionsOf(['가', '나']));
    fireEvent.keyDown(screen.getByLabelText('가 멤버십가'), { key: 'Enter' });

    expect(document.activeElement).toBe(screen.getByLabelText('나 멤버십가'));
  });

  it('거르던 단추가 없어지면 거르기도 끝나 모든 줄이 보인다', () => {
    const options = optionsOf(
      Array.from({ length: 12 }, (_, index) => `옵션${index + 1}`),
      (row, index) => ({ ...row, price: index === 0 ? null : 100 })
    );
    const { rerender } = mount(options);
    fireEvent.click(screen.getByText('판매가 없음 1'));
    expect(screen.queryByText('옵션2')).toBeNull();

    rerender(<Harness initial={options} priceAccess="rules" />);

    expect(screen.queryByText(/^판매가 없음/)).toBeNull();
    expect(screen.getByText('옵션2')).toBeTruthy();
    expect(
      screen
        .getByText('전체 12')
        .closest('button')
        ?.getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('옵션이 줄어 찾기와 거르기가 없어지면, 다시 늘어도 모든 줄이 보인다', () => {
    const many = optionsOf(count(12), (row, index) => ({
      ...row,
      price: index === 0 ? null : 100,
    }));
    mount(many);
    fireEvent.click(screen.getByText('판매가 없음 1'));
    type('옵션 이름으로 찾기', '값1');
    editOptions(() => optionsOf(count(3)));
    editOptions(() => many);

    expect(screen.getByLabelText('옵션 이름으로 찾기')).toHaveProperty(
      'value',
      ''
    );
    expect(screen.getByLabelText('값2 판매가')).toBeTruthy();
    expect(
      screen
        .getByText('전체 12')
        .closest('button')
        ?.getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('판매가 없음으로 거른 채 써도 쓰던 줄이 사라지지 않는다', () => {
    mount(optionsOf(count(11)));
    fireEvent.click(screen.getByText('판매가 없음 11'));
    type('값1 판매가', '1');

    expect(screen.getByLabelText('값1 판매가')).toBeTruthy();
  });

  it('가격 규칙이 있으면 칸 대신 가격 규칙으로 가는 버튼이 있다', () => {
    mount(optionsOf(['가']), { priceAccess: 'rules' });

    expect(screen.queryByLabelText('가 판매가')).toBeNull();

    fireEvent.click(screen.getByText('가격 규칙에서 고치기'));

    expect(openPricing).toHaveBeenCalledTimes(1);
  });

  it('권한이 없거나 읽지 못했으면 빈칸처럼 보이지 않는다', () => {
    const options = optionsOf(['가'], (row) => ({ ...row, price: 1800 }));
    const { unmount } = mount(options, {
      priceAccess: 'read',
      stockAccess: 'read',
    });

    expect(screen.queryByLabelText('가 판매가')).toBeNull();
    expect(screen.getByText('1,800원')).toBeTruthy();
    expect(screen.getByText('없음')).toBeTruthy();
    expect(screen.queryByLabelText('가 판매 방식')).toBeNull();
    expect(screen.getByText('재고 없어도 주문 받기')).toBeTruthy();
    unmount();

    mount(options, { priceAccess: 'unknown', stockAccess: 'unknown' });

    expect(screen.queryByText('1,800원')).toBeNull();
    expect(screen.getAllByText('확인 못 함')).toHaveLength(4);
  });
});

describe('한 번에 넣기', () => {
  function open() {
    fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
  }

  it('빈 칸은 기존 값을 바꾸지 않는다', () => {
    mount(optionsOf(['가', '나'], (row) => ({ ...row, price: 500 })));
    open();
    type('멤버십가', '300');
    fireEvent.click(screen.getByText('2개에 넣기'));

    expect(prices()).toEqual([
      [500, 300],
      [500, 300],
    ]);
    expect(current[0].saleMode).toBe('backorder');
  });

  it('선택이 있으면 선택한 줄에만 넣는다', () => {
    mount(optionsOf(['가', '나']));
    fireEvent.click(screen.getByLabelText('나 선택'));
    open();
    type('판매가', '700');
    fireEvent.click(screen.getByText('1개에 넣기'));

    expect(prices()).toEqual([
      [null, null],
      [700, null],
    ]);
  });

  it('넣을 값이 없거나 숫자가 아니면 창을 닫지 않고 알려 준다', () => {
    mount(optionsOf(['가']));
    open();
    fireEvent.click(screen.getByText('1개에 넣기'));

    expect(screen.getByRole('alert').textContent).toBe(
      '넣을 값을 하나는 써 주세요.'
    );

    type('판매가', '12.50');
    fireEvent.click(screen.getByText('1개에 넣기'));

    expect(screen.getByRole('alert').textContent).toBe(
      '1 이상의 정수만 넣어 주세요.'
    );
    expect(changed).not.toHaveBeenCalled();
  });

  it('0원은 넣지 않고 알려 준다', () => {
    mount(optionsOf(['가']));
    open();
    type('멤버십가', '0');
    fireEvent.click(screen.getByText('1개에 넣기'));

    expect(screen.getByRole('alert').textContent).toBe(ZERO_HINT);
    expect(changed).not.toHaveBeenCalled();
  });

  it('판매 중인 옵션이 한 번에 반영할 수 있는 수를 넘으면 넣지 않고, 몇 개까지인지 알려 준다', () => {
    const countHeld = (rows: EditorRow[]) =>
      rows.filter((row) => row.saleMode === 'soldOut').length * 300;
    const fillSoldOut = () => {
      fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
      type('판매 방식', 'soldOut');
      fireEvent.click(screen.getByText(/개에 넣기/));
    };
    const modes = () => current.map((row) => row.saleMode);
    mount(
      optionsOf(['가', '나'], (row) => ({ ...row, saleMode: 'stock' })),
      { countHeld }
    );

    fillSoldOut();

    expect(modes()).toEqual(['stock', 'stock']);
    expect(toast.error).toHaveBeenCalledWith(
      '판매 중인 옵션은 재고 연결과 판매 방식을 한 번에 500개까지 바꿀 수 있어요. 500개까지만 바꿔서 반영한 뒤 나머지를 바꿔 주세요.'
    );
    expect(toast).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('가 선택'));
    fillSoldOut();

    expect(modes()).toEqual(['soldOut', 'stock']);
  });

  it('되돌려도 한 번에 반영할 수 있는 수를 넘게 되면 되돌리지 않고 까닭을 알려 준다', () => {
    const countHeld = (rows: EditorRow[]) =>
      rows.filter((row) => row.saleMode === 'soldOut').length * 300;
    const modes = () => current.map((row) => row.saleMode);
    mount(
      optionsOf(['가', '나'], (row, index) => ({
        ...row,
        saleMode: index === 0 ? 'soldOut' : 'stock',
      })),
      { countHeld }
    );
    fireEvent.click(screen.getByLabelText('가 선택'));
    fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
    type('판매 방식', 'stock');
    fireEvent.click(screen.getByText(/개에 넣기/));
    editOptions((options) => ({
      ...options,
      rows: options.rows.map((row, index) =>
        index === 1 ? { ...row, saleMode: 'soldOut' } : row
      ),
    }));

    undoToast();

    expect(modes()).toEqual(['stock', 'soldOut']);
    expect(toast.error).toHaveBeenCalledWith(HELD_LIMIT_REASON);
  });

  it('판매 방식을 넣으면 날짜는 줄마다 원래 값으로 바뀐다', () => {
    const options = optionsOf(['가', '나'], (row, index) => ({
      ...row,
      saleMode: index === 0 ? 'stock' : 'comingSoon',
      date: '2027-03-03',
      policy: policy({
        comingSoonDate: '2027-01-01',
        restockDate: '2027-02-01',
      }),
    }));
    mount(options);

    open();
    type('판매 방식', 'comingSoon');
    fireEvent.click(screen.getByText('2개에 넣기'));

    expect(current.map((row) => row.date)).toEqual([
      '2027-01-01',
      '2027-03-03',
    ]);

    open();
    type('판매 방식', 'stock');
    fireEvent.click(screen.getByText('2개에 넣기'));

    expect(current.map((row) => row.date)).toEqual([
      '2027-03-03',
      '2027-02-01',
    ]);
  });
});

describe('찾는 중에 옵션이 바뀌면', () => {
  function shown() {
    return screen
      .queryAllByLabelText(/ 판매가$/)
      .map((input) => input.getAttribute('aria-label')?.replace(' 판매가', ''));
  }

  function add(...names: string[]) {
    editOptions((options) =>
      addValues(options, options.groups[0].clientId, names)
    );
  }

  function rename(index: number, name: string) {
    editOptions((options) => {
      const [group] = options.groups;

      return renameValue(
        options,
        group.clientId,
        group.values[index].clientId,
        name
      );
    });
  }

  it('이름을 고치거나 더하면 다시 거르고, 붙여넣기도 보이는 줄에만 한다', () => {
    mount(optionsOf(count(12)));
    type('옵션 이름으로 찾기', '레드');

    expect(shown()).toEqual([]);

    rename(0, '레드');
    rename(2, '진한 레드');
    add('블루', '연한 레드');

    expect(shown()).toEqual(['레드', '진한 레드', '연한 레드']);

    paste('레드 판매가', '10\n20\n30');

    expect(
      current.filter((row) => row.price !== null).map((row) => row.label)
    ).toEqual(['레드', '진한 레드', '연한 레드']);
  });

  it('재고 연결을 골라야 하는 줄은 거르기로 안 보여도 물어보고, 줄은 일괄 작업에 넣지 않는다', () => {
    const options = optionsOf(count(12), (row, index) => ({
      ...row,
      variantId: `var-${index}`,
    }));
    const [row] = options.rows;
    const choose = jest.fn();
    mount(options, {
      linkConflicts: {
        edits: [
          {
            row,
            current: {
              ...row,
              sku: { id: 'theirs', name: '남의 재고' },
              saleMode: 'soldOut',
            },
            item: {
              variantId: 'var-0',
              exists: true,
              matching: null,
              projection: null,
              hasPolicy: false,
              stockPolicy: policy({}),
            },
          },
        ],
        waitingId: null,
        choose,
      },
    });
    type('옵션 이름으로 찾기', '값12');

    expect(shown()).toEqual(['값12']);
    expect(screen.getByRole('group', { name: '값1' })).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/지금 값.*남의 재고/));
    fireEvent.click(screen.getByText('고른 값으로 계속하기'));

    expect(choose).toHaveBeenCalledWith('var-0', 'current');
  });

  it('고른 줄의 이름이 바뀌어 안 보이면 안 보이는 옵션으로 센다', () => {
    mount(optionsOf(count(12)));
    type('옵션 이름으로 찾기', '값12');
    fireEvent.click(screen.getByLabelText('값12 선택'));
    rename(11, '블랙');

    expect(shown()).toEqual([]);

    fireEvent.click(screen.getByText('가격·판매 방식 넣기'));

    expect(
      screen.getByText(/지금 안 보이는 옵션 1개도 들어 있어요/)
    ).toBeTruthy();
  });

  it('쓰고 있는 줄은 옵션이 바뀌어도 남는다', () => {
    mount(optionsOf(count(12)));
    fireEvent.click(screen.getByText('판매가 없음 12'));
    act(() => screen.getByLabelText('값1 판매가').focus());
    type('값1 판매가', '100');
    add('블루');

    expect(shown()).toContain('값1');

    act(() => screen.getByLabelText('값2 판매가').focus());
    add('그린');

    expect(shown()).not.toContain('값1');
  });
});

describe('줄', () => {
  it('빈 줄이 섞인 가격을 붙여넣으면 바뀐 줄만 다시 그린다', () => {
    mount(optionsOf(count(20), (row) => ({ ...row, price: 100 })));
    mockRendered.mockClear();
    paste('값1 판매가', '100\n\n300\n\n500');

    expect(
      mockRendered.mock.calls
        .map(([label]) => label)
        .filter((label) => label !== '전체 선택')
    ).toEqual(['값3 선택', '값5 선택']);
  });

  it('재고를 읽기만 할 때의 빈칸은 연결할 수 있는 빈칸과 다르게 보인다', () => {
    const { unmount } = mount(optionsOf(['가']));

    expect(screen.getByLabelText('가 재고 고르기').className).toContain(
      'border-dashed'
    );
    unmount();
    mount(optionsOf(['가']), { stockAccess: 'read' });

    expect(screen.queryByLabelText('가 재고 고르기')).toBeNull();
    expect(screen.getByText('연결 안 됨').className).not.toContain('border');
  });

  it('240줄에서 한 칸을 고치면 그 줄만 다시 그린다', () => {
    mount(optionsOf(count(240)));
    mockRendered.mockClear();
    type('값7 판매가', '100');

    const rows = mockRendered.mock.calls
      .map(([label]) => label)
      .filter((label) => label !== '전체 선택');

    expect(rows).toEqual(['값7 선택']);
  });

  it('판매 방식을 바꾸면 날짜의 이름과 값이 함께 바뀐다', () => {
    const options = optionsOf(['가'], (row) => ({
      ...row,
      date: '2027-03-03',
      policy: policy({ comingSoonDate: '2027-01-01' }),
    }));
    mount(options);
    fireEvent.click(screen.getByText('더보기'));

    expect(screen.getByLabelText('재입고 예정일')).toHaveProperty(
      'value',
      '2027-03-03'
    );

    type('가 판매 방식', 'comingSoon');

    expect(screen.getByLabelText('출시일')).toHaveProperty(
      'value',
      '2027-01-01'
    );
  });

  it('묶음은 첫 이름과 개수를 보여 주고 빠지는 수량을 고치지 못한다', () => {
    mount(
      optionsOf(['가'], (row) => ({
        ...row,
        bundle: [
          { skuId: 'a', name: '브러쉬', quantity: 1 },
          { skuId: 'b', name: '글루', quantity: 2 },
        ],
      }))
    );
    fireEvent.click(screen.getByText('더보기'));

    expect(screen.getByText('브러쉬 외 1개')).toBeTruthy();
    expect(screen.queryByLabelText('1개 팔리면 빠지는 재고')).toBeNull();
  });

  it('빠지는 수량은 1 이상의 정수만 받는다', () => {
    mount(
      optionsOf(['가'], (row) => ({ ...row, sku: { id: 'a', name: '글루' } }))
    );
    fireEvent.click(screen.getByText('더보기'));
    type('1개 팔리면 빠지는 재고', '0');

    expect(current[0].quantityPerSale).toBe(1);
    expect(screen.getByRole('alert')).toBeTruthy();

    type('1개 팔리면 빠지는 재고', '3');

    expect(current[0].quantityPerSale).toBe(3);
  });

  it('판매 안 함과 다시 판매하기', () => {
    mount(optionsOf(['가']));
    fireEvent.click(screen.getByText('더보기'));
    fireEvent.click(screen.getByText('이 옵션 판매 안 함'));

    expect(current[0].active).toBe(false);

    fireEvent.click(screen.getByText('다시 판매하기'));

    expect(current[0].active).toBe(true);
  });

  it('옵션이 10개 이하면 찾기와 거르기가 없다', () => {
    mount(optionsOf(count(10)));

    expect(screen.queryByLabelText('옵션 이름으로 찾기')).toBeNull();
  });

  it('빈 곳으로 갈 때 가려져 있으면 거르기를 푼다', () => {
    mount(
      optionsOf(count(12), (row, index) => ({
        ...row,
        price: index === 11 ? null : 1000,
      }))
    );
    type('옵션 이름으로 찾기', '값3');

    expect(screen.queryByLabelText('값12 판매가')).toBeNull();

    act(() => {
      table.current?.focusEmpty('price');
    });

    expect(document.activeElement).toBe(screen.getByLabelText('값12 판매가'));
  });
});

describe('재고 연결', () => {
  it('칸에서 찾아 고르고, 되돌리고, 끊을 수 있다', async () => {
    found('젤 [가]');
    mount(optionsOf(['가']));
    fireEvent.click(screen.getByLabelText('가 재고 고르기'));
    fireEvent.click(await screen.findByRole('button', { name: /^젤 \[가\]/ }));

    expect(mockSearch).toHaveBeenCalledWith({ q: '젤', limit: 20, offset: 0 });
    expect(current[0].sku).toEqual({
      id: '젤 [가]',
      name: '젤 [가]',
      code: 'C-젤 [가]',
    });
    undoToast();
    expect(current[0].sku).toBeNull();

    fireEvent.click(screen.getByLabelText('가 재고 고르기'));
    fireEvent.click(await screen.findByRole('button', { name: /^젤 \[가\]/ }));
    fireEvent.click(screen.getByLabelText('가 재고 바꾸기'));
    fireEvent.click(await screen.findByRole('button', { name: '연결 끊기' }));
    expect(current[0].sku).toBeNull();
  });

  it('찾을 이름이 없으면 재고를 부르지 않고, 쓰면 찾는다', async () => {
    found('젤 [가]');
    mount(optionsOf(['가']), { productName: '' });
    fireEvent.click(screen.getByLabelText('가 재고 고르기'));

    expect(await screen.findByText('찾을 이름을 써 주세요.')).toBeTruthy();
    expect(mockSearch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('재고 이름이나 코드로 찾기'), {
      target: { value: '젤' },
    });
    expect(
      await screen.findByRole('button', { name: /^젤 \[가\]/ })
    ).toBeTruthy();
    expect(mockSearch).toHaveBeenCalledTimes(1);
  });

  it('찾을 권한이 없으면 없다고 하지 않고 권한을 알린다', async () => {
    mockSearch.mockRejectedValue({ statusCode: 403, message: '' });
    mount(optionsOf(['가']));
    fireEvent.click(screen.getByLabelText('가 재고 고르기'));

    expect(
      await screen.findByText('재고를 볼 권한이 없어서 찾지 못했어요.')
    ).toBeTruthy();
    expect(screen.queryByText(/맞는 재고가 없어요/)).toBeNull();
  });

  it('이름이 같은 재고는 보여 준 뒤 한 번에 연결하고 한 번에 되돌린다', async () => {
    found(...count(7).map((name) => `젤 [${name}]`));
    mount(optionsOf(count(8)));
    fireEvent.click(
      screen.getByRole('button', { name: '이름이 같은 재고 연결하기' })
    );
    const confirm = await screen.findByRole('button', { name: '7개 연결하기' });

    expect(document.querySelectorAll('[data-link]')).toHaveLength(5);
    expect(screen.getByText('외 2개')).toBeTruthy();
    expect(screen.getByText('1개는 이름이 같은 재고가 없어요.')).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    expect(current.map((row) => row.sku?.name ?? null)).toEqual([
      ...count(7).map((name) => `젤 [${name}]`),
      null,
    ]);

    undoToast();
    expect(current.every((row) => row.sku === null)).toBe(true);
  });

  it('재고를 다 읽지 못하면 연결할 재고를 말하지 않는다', async () => {
    mockSearch.mockRejectedValue(new Error('offline'));
    mount(optionsOf(['가']));
    fireEvent.click(
      screen.getByRole('button', { name: '이름이 같은 재고 연결하기' })
    );

    expect(
      await screen.findByRole('button', { name: '다시 찾기' })
    ).toBeTruthy();
    expect(screen.queryByText(/재고가 없어요/)).toBeNull();
    expect(screen.queryByRole('button', { name: /연결하기$/ })).toBeNull();
  });

  it('만들 권한이 없으면 연결만 보인다', () => {
    mount(optionsOf(['가']), { newSkus: { ...newSkus, allowed: false } });

    expect(
      screen.getByRole('button', { name: '이름이 같은 재고 연결하기' })
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '없는 재고 만들기' })
    ).toBeNull();
  });

  describe('만들어졌는지 모르면', () => {
    function mountUnknown() {
      const options = optionsOf(['가', '나']);

      mount(options, {
        newSkus: { ...newSkus, unknownKeys: new Set([options.rows[0].key]) },
      });
    }

    async function press(name: string) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
      });
    }

    it('만들기를 막고, 그 줄에 모른다고 알리며 줄에서도 다시 확인하게 한다', async () => {
      recheck.mockResolvedValue({ status: 'created', count: 1 });
      mountUnknown();

      expect(
        screen.queryByRole('button', { name: '없는 재고 만들기' })
      ).toBeNull();
      expect(
        screen.getAllByText('재고가 만들어졌는지 아직 몰라요.')
      ).toHaveLength(1);

      await press('가 다시 확인');
      expect(recheck).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith('새 재고 1개를 만들었어요.');
    });

    it.each([
      [{ status: 'unknown' }, /아직 확인하지 못했어요/],
      [{ status: 'refused', reason: '지운 재고예요.' }, /지운 재고예요/],
      [{ status: 'taken', taken: [] }, /이미 같은 이름의 재고가 있어서/],
      [{ status: 'partial', count: 0, missing: ['젤'] }, /젤/],
    ])('다시 확인의 답이 %j 이면 그대로 알린다', async (result, message) => {
      recheck.mockResolvedValue(result);
      mountUnknown();

      await press('다시 확인하기');

      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(message));
      expect(toast.success).not.toHaveBeenCalled();
    });
  });

  it('모두 연결했으면 한 번에 하는 단추가 없다', () => {
    const linked = { id: 's', name: '재고' };
    mount(optionsOf(['가'], (row) => ({ ...row, sku: linked })));

    expect(screen.queryByText('이름이 같은 재고 연결하기')).toBeNull();
  });

  it('걸러 보는 중에는 보이는 줄만, 고른 줄이 있으면 고른 줄만 연결한다', async () => {
    found(...count(12).map((name) => `젤 [${name}]`));
    mount(optionsOf(count(12)));
    type('옵션 이름으로 찾기', '값1');
    fireEvent.click(screen.getByText('이름이 같은 재고 연결하기'));

    expect(await screen.findByText(/^지금 보이는 옵션 4개/)).toBeTruthy();
    fireEvent.click(
      await screen.findByRole('button', { name: '4개 연결하기' })
    );
    expect(current.filter((row) => row.sku).map((row) => row.label)).toEqual([
      '값1',
      '값10',
      '값11',
      '값12',
    ]);

    type('옵션 이름으로 찾기', '');
    fireEvent.click(screen.getByLabelText('값2 선택'));
    fireEvent.click(screen.getByText('이름이 같은 재고 연결하기'));

    expect(await screen.findByText(/^선택한 옵션 1개/)).toBeTruthy();
    fireEvent.click(
      await screen.findByRole('button', { name: '1개 연결하기' })
    );
    expect(current[1].sku?.name).toBe('젤 [값2]');
    expect(current[2].sku).toBeNull();
  });

  it('한 줄만 연결하면 골라 둔 줄이 풀리지 않는다', async () => {
    newSkus.create.mockResolvedValue({
      status: 'taken',
      taken: [{ name: '젤 [값1]', skus: [{ id: 's1', name: '젤 [값1]' }] }],
    });
    found();
    mount(optionsOf(count(3)));
    fireEvent.click(screen.getByLabelText('값2 선택'));
    fireEvent.click(screen.getByLabelText('값1 재고 고르기'));
    fireEvent.click(
      await screen.findByRole('button', { name: '새 재고로 만들기' })
    );
    fireEvent.click(await screen.findByRole('radio', { name: /^무제한/ }));

    for (const name of [
      '만들고 연결하기',
      '이 재고에 연결하기',
      '1개 연결하기',
    ]) {
      fireEvent.click(await screen.findByRole('button', { name }));
    }

    expect(current[0].sku?.id).toBe('s1');
    expect(screen.getByLabelText<HTMLInputElement>('값2 선택').checked).toBe(
      true
    );
  });

  it('재고를 다시 읽다 실패하면 연결하기를 막는다', async () => {
    found('젤 [가]');
    mount(optionsOf(['가']));
    fireEvent.click(screen.getByText('이름이 같은 재고 연결하기'));
    const button = await screen.findByRole('button', { name: '1개 연결하기' });
    mockSearch.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true));
    expect(screen.getByRole('button', { name: '다시 찾기' })).toBeTruthy();
  });
});

describe('옵션 사진', () => {
  function withPhoto(options: Options, index: number, after: string) {
    return setPhoto(options, {
      valueId: options.groups[0].values[index].clientId,
      before: null,
      after,
    });
  }

  it('더보기에서 지우면 그 줄만 다시 그리고 되돌릴 수 있다', () => {
    mount(withPhoto(optionsOf(count(20)), 2, 'f3'));
    fireEvent.click(screen.getByLabelText('값3 더보기'));
    mockRendered.mockClear();
    fireEvent.click(screen.getByText('사진 지우기'));

    expect(screen.getByLabelText('값3 사진 넣기')).toBeTruthy();
    expect(screen.queryByText('사진 지우기')).toBeNull();
    expect(
      mockRendered.mock.calls
        .map(([label]) => label)
        .filter((label) => label !== '전체 선택')
    ).toEqual(['값3 선택']);
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe('값3 사진을 지웠어요.');

    undoToast();

    expect(screen.getByLabelText('값3 사진 다시 자르기')).toBeTruthy();
  });

  it('240줄에 사진을 올리는 동안 사진이 들어간 줄만 다시 그린다', async () => {
    const finish = new Map<string, () => void>();
    mockUpload.mockImplementation(
      (file: File) =>
        new Promise((resolve) => {
          finish.set(file.name, () => resolve({ id: `f-${file.name}` }));
        })
    );
    mount(optionsOf(count(240)));
    fireEvent.click(screen.getByText('사진 여러 장 올리기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: {
        files: ['값3.jpg', '값7.jpg'].map(
          (name) => new File(['x'], name, { type: 'image/jpeg' })
        ),
      },
    });
    mockRendered.mockClear();
    fireEvent.click(screen.getByText('사진 2장 넣기'));
    await waitFor(() => expect(finish.size).toBe(2));
    const drawn = () =>
      mockRendered.mock.calls
        .map(([label]) => label)
        .filter((label) => label !== '전체 선택');

    expect(drawn()).toEqual([]);

    await act(async () => finish.get('값7.jpg')?.());

    expect(drawn()).toEqual(['값7 선택']);

    await act(async () => finish.get('값3.jpg')?.());

    expect(drawn()).toEqual(['값7 선택', '값3 선택']);
  });

  it('종류가 둘이면 사진 단추는 사진을 붙일 값의 이름을 쓴다', () => {
    const colors = optionsOf(['빨강', '파랑']);
    const both = addGroup(colors);
    mount(addValues(both, both.groups[1].clientId, ['S', 'M']));

    expect(screen.getAllByLabelText('빨강 사진 넣기')).toHaveLength(2);
    expect(screen.getAllByLabelText('파랑 사진 넣기')).toHaveLength(2);
  });

  it('가격과 재고를 고칠 수 없어도 사진은 올릴 수 있다', () => {
    mount(optionsOf(['가']), { priceAccess: 'rules', stockAccess: 'read' });

    expect(screen.queryByText('판매 방식 넣기')).toBeNull();

    fireEvent.click(screen.getByText('사진 여러 장 올리기'));

    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('옵션이 없거나 읽기만 할 때는 사진 단추가 없다', () => {
    const { unmount } = mount(optionsOf([]));

    expect(screen.queryByText('사진 여러 장 올리기')).toBeNull();
    expect(screen.queryByText('사진')).toBeNull();

    unmount();
    mount(withPhoto(optionsOf(['가', '나']), 0, 'f1'), { readOnly: true });

    expect(screen.queryByText('사진 여러 장 올리기')).toBeNull();
    expect(screen.queryByLabelText(/사진 (넣기|다시 자르기)$/)).toBeNull();
    expect(document.querySelectorAll('tbody img')).toHaveLength(1);
  });
});

it('판매 중인 묶음 재고는 바꿀 수 있는 화면으로 보낸다', () => {
  const bundle = [
    { skuId: 'a', name: '가', quantity: 1 },
    { skuId: 'b', name: '나', quantity: 2 },
  ];
  mount(
    optionsOf(['가', '나'], (row, index) =>
      index === 0 ? { ...row, bundle } : row
    ),
    { bundleHref: '/matching/products?search=x' }
  );

  expect(
    screen
      .getAllByRole('link', { name: '상품 매칭에서 바꾸기' })
      .map((link) => link.getAttribute('href'))
  ).toEqual(['/matching/products?search=x']);
});

describe('옵션을 바꾸지 못하게 잠근 동안', () => {
  it('고른 값을 기다리는 옵션에 기다린다고 알린다', () => {
    const options = optionsOf(['가', '나'], (row) => ({
      ...row,
      variantId: `var-${row.label}`,
    }));
    const [row] = options.rows;
    mount(options, {
      linkConflicts: {
        edits: [
          {
            row,
            current: { ...row, sku: { id: 'sku-new', name: '남의 재고' } },
            item: {
              variantId: 'var-가',
              exists: true,
              matching: null,
              stockPolicy: policy({}),
              projection: null,
            },
          },
        ],
        waitingId: 'var-가',
        choose: jest.fn(),
      },
    });

    expect(screen.getByText('저장이 끝나기를 기다리고 있어요')).toHaveProperty(
      'disabled',
      true
    );
  });

  it('여러 줄에 넣은 값이 들어가지 않으면 넣었다고 하지 않는다', () => {
    mount(optionsOf(['가', '나']), { onChange: jest.fn() });
    fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
    type('판매가', '2000');
    fireEvent.click(screen.getByText(/개에 넣기/));

    expect(toast).not.toHaveBeenCalled();
  });

  it('그때 올라온 사진은 버리지 않고 다시 넣을 수 있게 남긴다', async () => {
    mockUpload.mockResolvedValue({ id: 'f-1' });
    mount(optionsOf(['가', '나']), { onOptionsChange: jest.fn() });
    fireEvent.click(screen.getByText('사진 여러 장 올리기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: { files: [new File(['x'], '가.jpg', { type: 'image/jpeg' })] },
    });
    await act(async () => {
      fireEvent.click(screen.getByText('사진 1장 넣기'));
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '사진 1장을 올리지 못했어요. 다시 넣어 주세요.'
      )
    );
    expect(toast).not.toHaveBeenCalled();
  });
});
