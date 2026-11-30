/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  DeliveryMessagePage,
  DeliveryMessageQuery,
} from '@/lib/api/domains/orders/delivery-messages.client';
import DeliveryMessagesTemplate from './index';

let mockParams = new URLSearchParams();
let mockHeld: string[] = [];
const mockReplace = jest.fn((url: string) => {
  mockParams = new URLSearchParams(url.split('?')[1] ?? '');
});
const mockRefetch = jest.fn();
const mockQuery = jest.fn<void, [DeliveryMessageQuery]>();
let mockList: {
  data?: DeliveryMessagePage;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
};

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/order/delivery-messages',
  useSearchParams: () => mockParams,
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: (anyOf: string[]) => anyOf.some((key) => mockHeld.includes(key)),
  }),
}));

jest.mock('../components/phrase-dialog', () => ({ PhraseDialog: () => null }));

jest.mock('@/lib/services/orders', () => ({
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
  useDeliveryMessages: (query: DeliveryMessageQuery) => {
    mockQuery(query);

    return { ...mockList, refetch: mockRefetch };
  },
}));

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => undefined;
});

const page = (
  override: Partial<DeliveryMessagePage> = {}
): DeliveryMessagePage => ({
  total: 12,
  highlightedTotal: 1,
  matchedTotal: 1,
  highlightPhrases: ['빨리', '제조일', '쇼핑백'],
  items: [
    {
      salesOrderId: 'so-1',
      orderNo: '3900',
      salesChannel: 'naver',
      orderDate: '2026-11-29T16:00:00.000Z',
      customerName: '김주문',
      recipientName: null,
      firstProductName: '펌제',
      productCount: 3,
      totalQty: 7,
      note: '빨리 보내고 쇼핑백 주세요 (비밀번호 있음)',
      entranceHidden: true,
    },
  ],
  ...override,
});

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date('2026-11-30T03:00:00Z'),
    doNotFake: ['setTimeout', 'setInterval', 'queueMicrotask'],
  });
  mockParams = new URLSearchParams();
  mockHeld = ['fulfillment.recipient.read'];
  mockReplace.mockClear();
  mockRefetch.mockClear();
  mockQuery.mockClear();
  mockList = { data: page(), isLoading: false, isError: false, error: null };
});

afterEach(() => jest.useRealTimers());

const search = () => fireEvent.click(screen.getByRole('button', { name: '검색' }));

describe('배송메시지 확인', () => {
  it('처음에는 최근 7일의 강조 문구 주문을 부른다', () => {
    render(<DeliveryMessagesTemplate />);

    expect(mockQuery).toHaveBeenLastCalledWith({
      from: '2026-11-24',
      to: '2026-11-30',
      salesChannel: undefined,
      stage: 'all',
      highlightedOnly: true,
      keywordType: undefined,
      keyword: undefined,
      limit: 50,
      offset: 0,
    });
  });

  it('조건은 검색을 눌러야 적용되고 주소에 남는다', () => {
    const { rerender } = render(<DeliveryMessagesTemplate />);

    fireEvent.click(screen.getByRole('radio', { name: '송장 전' }));
    fireEvent.click(
      screen.getByRole('checkbox', { name: '강조 문구가 있는 것만 표시' })
    );
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: ' 3900 ' },
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockQuery.mock.lastCall?.[0].stage).toBe('all');

    search();
    rerender(<DeliveryMessagesTemplate />);

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockParams.get('stage')).toBe('before_waybill');
    expect(mockParams.toString()).not.toContain('3900');
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stage: 'before_waybill',
        highlightedOnly: false,
        keywordType: 'all',
        keyword: '3900',
      })
    );
  });

  it('같은 조건으로 다시 검색하면 새로 불러온다', () => {
    render(<DeliveryMessagesTemplate />);

    search();

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('검색어만 바꿔 검색하면 주소는 그대로 두고 쪽을 넘겨도 검색어를 지킨다', () => {
    mockList.data = page({ matchedTotal: 120 });
    const { rerender, unmount } = render(<DeliveryMessagesTemplate />);

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '김고객' },
    });
    search();

    expect(mockRefetch).not.toHaveBeenCalled();
    expect(mockQuery.mock.lastCall?.[0].keyword).toBe('김고객');
    expect(screen.getByLabelText('검색어')).toHaveProperty('value', '김고객');

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    rerender(<DeliveryMessagesTemplate />);

    expect(mockQuery.mock.lastCall?.[0]).toMatchObject({
      keyword: '김고객',
      offset: 50,
    });
    expect(mockParams.toString()).toBe('from=2026-11-24&to=2026-11-30&page=2');

    unmount();
    render(<DeliveryMessagesTemplate />);

    expect(screen.getByLabelText('검색어')).toHaveProperty('value', '');
    expect(mockQuery.mock.lastCall?.[0].keyword).toBeUndefined();
  });

  it('주소 반영이 늦어도 새 조건을 바로 쓰고 옛 조건과 섞지 않는다', () => {
    mockReplace.mockImplementationOnce(() => undefined);
    const { rerender } = render(<DeliveryMessagesTemplate />);

    fireEvent.click(screen.getByRole('radio', { name: '송장 전' }));
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '3900' },
    });
    search();

    expect(mockQuery.mock.lastCall?.[0]).toMatchObject({
      stage: 'before_waybill',
      keyword: '3900',
    });
    expect(
      mockQuery.mock.calls.some(
        ([query]) => query.keyword === '3900' && query.stage === 'all'
      )
    ).toBe(false);

    mockParams = new URLSearchParams(mockReplace.mock.calls[0][0].split('?')[1]);
    rerender(<DeliveryMessagesTemplate />);

    expect(mockQuery.mock.lastCall?.[0].keyword).toBe('3900');
  });

  it('잘못된 기간은 검색하지 않고 알려 준다', () => {
    render(<DeliveryMessagesTemplate />);

    fireEvent.change(screen.getByLabelText('시작일'), {
      target: { value: '2026-01-01' },
    });
    search();

    expect(screen.getByRole('alert').textContent).toBe(
      '한 번에 최대 92일까지 볼 수 있습니다.'
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('주소가 바뀌면 입력칸도 그 조건을 따른다', () => {
    const { rerender } = render(<DeliveryMessagesTemplate />);

    mockParams = new URLSearchParams('from=2026-11-01&to=2026-11-02');
    rerender(<DeliveryMessagesTemplate />);

    expect(screen.getByLabelText('시작일')).toHaveProperty(
      'value',
      '2026-11-01'
    );
  });

  it('건수와 강조 문구, 주문 한 줄을 그린다', () => {
    render(<DeliveryMessagesTemplate />);

    expect(screen.getByText('상세요구사항이 입력된 주문 12건')).toBeTruthy();
    expect(screen.getByText('강조 1건').className).toContain('text-[#dc2626]');
    expect(screen.getByText('강조 문구: 빨리, 제조일, 쇼핑백')).toBeTruthy();

    const row = screen.getAllByRole('row')[1];

    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    ).toEqual([
      '2026-11-30',
      '네이버 스마트스토어',
      '#3900',
      '김주문 / -',
      '펌제 외 2종',
      '7',
      '빨리 보내고 쇼핑백 주세요 (비밀번호 있음)',
    ]);
    expect(
      within(row).getByRole('link', { name: '#3900' }).getAttribute('href')
    ).toBe('/order/history?orderNo=3900');
    expect(
      [...row.querySelectorAll('mark')].map((mark) => mark.textContent)
    ).toEqual(['빨리', '쇼핑백']);
  });

  it('강조 문구가 없으면 없다고 적는다', () => {
    mockList.data = page({ highlightPhrases: [] });
    render(<DeliveryMessagesTemplate />);

    expect(screen.getByText('강조 문구 없음')).toBeTruthy();
  });

  it('겹치는 문구는 긴 것을 강조한다', () => {
    mockList.data = page({ highlightPhrases: ['빨리', '빨리 보내고'] });
    render(<DeliveryMessagesTemplate />);

    expect(
      [...document.querySelectorAll('mark')].map((mark) => mark.textContent)
    ).toEqual(['빨리 보내고']);
  });

  it('메시지의 태그는 글자로 그린다', () => {
    const [item] = page().items;

    mockList.data = page({ items: [{ ...item, note: '<b>빨리</b>' }] });
    render(<DeliveryMessagesTemplate />);

    const cell = screen.getAllByRole('cell')[6];

    expect(cell.textContent).toBe('<b>빨리</b>');
    expect(cell.querySelector('b')).toBeNull();
  });

  it('빈 목록 문구는 강조만 볼 때와 전체를 볼 때가 다르다', () => {
    mockList.data = page({ matchedTotal: 0, items: [] });
    const { rerender } = render(<DeliveryMessagesTemplate />);

    expect(screen.getByText('강조 문구가 있는 주문이 없습니다.')).toBeTruthy();

    mockParams = new URLSearchParams('highlight=all');
    rerender(<DeliveryMessagesTemplate />);

    expect(
      screen.getByText('상세요구사항이 입력된 주문이 없습니다.')
    ).toBeTruthy();
  });

  it('불러오는 중과 실패를 그리고 다시 불러온다', () => {
    mockList = { isLoading: true, isError: false, error: null };
    const { rerender } = render(<DeliveryMessagesTemplate />);

    expect(screen.getByText('배송메시지를 불러오는 중입니다.')).toBeTruthy();

    mockList = { isLoading: false, isError: true, error: new Error('x') };
    rerender(<DeliveryMessagesTemplate />);

    expect(screen.getByText('배송메시지를 불러오지 못했습니다.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('50개씩 쪽을 나눈다', () => {
    mockList.data = page({ matchedTotal: 120 });
    const { rerender } = render(<DeliveryMessagesTemplate />);

    expect(screen.getByRole('button', { name: '이전' })).toHaveProperty(
      'disabled',
      true
    );

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    rerender(<DeliveryMessagesTemplate />);

    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(mockQuery.mock.lastCall?.[0].offset).toBe(50);
  });

  it('지난 쪽에서 목록이 줄면 마지막 쪽으로 돌아간다', () => {
    mockParams = new URLSearchParams('page=9');
    mockList.data = page({ matchedTotal: 60, items: [] });
    render(<DeliveryMessagesTemplate />);

    expect(screen.getByText('이 쪽에는 주문이 없습니다.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '이전' }));

    expect(mockParams.get('page')).toBe('2');
  });

  it.each([
    ['fulfillment.recipient.read', true],
    ['customer.pii.read', false],
  ])('%s 만 있을 때 수령자 검색을 보이는지', async (permission, shown) => {
    jest.useRealTimers();
    mockHeld = [permission];
    render(<DeliveryMessagesTemplate />);

    screen.getByRole('combobox', { name: '통합검색' }).focus();
    await userEvent.keyboard('{Enter}');

    expect(screen.getByRole('option', { name: '주문번호' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: '수령자' }) !== null).toBe(
      shown
    );
  });

  it('권한 없이 수령자 검색 주소로 오면 통합검색으로 연다', () => {
    mockHeld = [];
    mockParams = new URLSearchParams('kt=recipient');
    render(<DeliveryMessagesTemplate />);

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '3900' },
    });
    search();

    expect(mockQuery.mock.lastCall?.[0].keywordType).toBe('all');
    expect(
      screen.getByRole('combobox', { name: '통합검색' }).textContent
    ).toBe('통합검색');
  });
});
