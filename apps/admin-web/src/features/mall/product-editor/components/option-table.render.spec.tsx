/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import {
  createRef,
  useCallback,
  useState,
  type ComponentProps,
  type RefObject,
} from 'react';
import { toast } from 'sonner';
import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { EditorRow } from '../model/editor-row';
import { addGroup, addValues, type Options } from '../model/option-edits';
import { OptionTable, type OptionTableHandle } from './option-table';

const mockRendered = jest.fn();

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string) => `/files/${id}`,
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
const changed = jest.fn();
let current: EditorRow[];
let table: RefObject<OptionTableHandle | null>;

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => jest.clearAllMocks());

afterEach(cleanup);

function optionsOf(
  names: string[],
  patch: (row: EditorRow, index: number) => EditorRow = (row) => row
): Options {
  const base = addGroup({ groups: [], rows: [] });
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
  const [rows, setRows] = useState(initial.rows);

  const change = useCallback((update: (rows: EditorRow[]) => EditorRow[]) => {
    changed();
    current = update(current);
    setRows(current);
  }, []);

  return (
    <OptionTable
      ref={table}
      groups={initial.groups}
      rows={rows}
      policies={new Map()}
      priceAccess="edit"
      stockAccess="edit"
      countsStock
      readOnly={false}
      onChange={change}
      onOpenPricing={openPricing}
      {...props}
    />
  );
}

function mount(initial: Options, props: Partial<TableProps> = {}) {
  current = initial.rows;
  table = createRef();

  return render(<Harness initial={initial} {...props} />);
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

function isAction(value: unknown): value is { onClick: () => void } {
  return typeof value === 'object' && value !== null && 'onClick' in value;
}

function undo() {
  const action = jest.mocked(toast).mock.lastCall?.[1]?.action;

  if (!isAction(action)) {
    throw new Error('undo action is missing');
  }

  act(() => action.onClick());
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

    undo();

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
      '0 이상의 정수만 넣어 주세요.'
    );

    paste('가 판매가', `10\n${bad}`);

    expect(toast.error).toHaveBeenCalledWith(
      `${bad} 때문에 아무것도 넣지 않았어요. 0 이상의 정수만 넣어 주세요.`
    );
    expect(prices()).toEqual([
      [500, null],
      [500, null],
    ]);
    expect(changed).not.toHaveBeenCalled();
  });

  it('Enter 는 보이는 다음 줄의 같은 칸으로 간다', () => {
    mount(optionsOf(['가', '나']));
    fireEvent.keyDown(screen.getByLabelText('가 멤버십가'), { key: 'Enter' });

    expect(document.activeElement).toBe(screen.getByLabelText('나 멤버십가'));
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
    expect(screen.getByText('재고만큼만 판매')).toBeTruthy();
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
    expect(current[0].saleMode).toBe('stock');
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
      '0 이상의 정수만 넣어 주세요.'
    );
    expect(changed).not.toHaveBeenCalled();
  });

  it('판매 방식을 넣으면 날짜는 줄마다 원래 값으로 바뀐다', () => {
    const options = optionsOf(['가', '나'], (row, index) => ({
      ...row,
      saleMode: index === 0 ? 'stock' : 'comingSoon',
      date: '2027-03-03',
    }));
    const policies = new Map(
      options.rows.map((row) => [
        row.key,
        policy({ comingSoonDate: '2027-01-01', restockDate: '2027-02-01' }),
      ])
    );
    mount(options, { policies });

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
      '2027-02-01',
      '2027-02-01',
    ]);
  });
});

describe('줄', () => {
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
    }));
    mount(options, {
      policies: new Map([
        [options.rows[0].key, policy({ comingSoonDate: '2027-01-01' })],
      ]),
    });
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
