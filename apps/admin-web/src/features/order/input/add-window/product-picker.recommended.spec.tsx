/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProductPicker, type RecommendedPick } from './product-picker';

const mockMasters = jest.fn();

jest.mock('@/lib/services/products', () => ({
  useMastersSummary: (query: { q?: string }) => mockMasters(query),
  useVariantRowsByMaster: () => ({ data: undefined }),
  useVariantsBatch: () => ({ data: undefined }),
}));

const HEADING =
  '추천 · 이 상품과 함께 주문된 적이 많은 순서입니다. 검색하면 전체 상품에서 찾습니다.';

const items: RecommendedPick[] = [
  {
    masterId: 'm1',
    variantId: 'v1',
    name: '추천 상품 하나',
    optionText: '빨강',
    price: 1500,
    thumbnail: null,
    reason: '함께 주문 3건',
  },
  {
    masterId: 'm2',
    variantId: 'v2',
    name: '추천 상품 둘',
    optionText: '',
    price: null,
    thumbnail: null,
    reason: '같은 카테고리',
  },
];

beforeEach(() => {
  mockMasters.mockReset().mockReturnValue({
    data: { data: [] },
    isError: false,
    isPending: false,
  });
});

describe('ProductPicker recommended', () => {
  it('검색어가 비어 있으면 안내와 추천 줄을 보인다', () => {
    render(
      <ProductPicker
        multi
        initialKeyword=""
        recommended={{ heading: HEADING, items }}
        onPick={jest.fn()}
        onClose={jest.fn()}
      />
    );

    const block = screen.getByRole('region', { name: HEADING });

    expect(within(block).getByText('추천 상품 하나')).toBeTruthy();
    expect(within(block).getByText('빨강')).toBeTruthy();
    expect(within(block).getByText('함께 주문 3건')).toBeTruthy();
    expect(within(block).getByText('1,500')).toBeTruthy();
    expect(within(block).getByText('추천 상품 둘')).toBeTruthy();
    expect(within(block).getByText('단일상품')).toBeTruthy();
    expect(within(block).getByText('같은 카테고리')).toBeTruthy();
    expect(within(block).getByText('가격 없음')).toBeTruthy();
    expect(within(block).getAllByText('이미지 없음')).toHaveLength(2);
  });

  it('multi 에서 추천 줄을 고르면 위 선택 표에 수량 1로 들어가고 선택됨으로 바뀐다', async () => {
    const user = userEvent.setup();
    const onPick = jest.fn();
    render(
      <ProductPicker
        multi
        initialKeyword=""
        recommended={{ heading: HEADING, items }}
        onPick={onPick}
        onClose={jest.fn()}
      />
    );

    const block = screen.getByRole('region', { name: HEADING });
    await user.click(
      within(block).getByRole('button', { name: '추천 상품 하나 선택하기' })
    );

    expect(screen.getByText('1개 선택')).toBeTruthy();
    expect(
      (screen.getByLabelText('추천 상품 하나 수량') as HTMLInputElement).value
    ).toBe('1');
    expect(
      within(block).queryByRole('button', { name: '추천 상품 하나 선택하기' })
    ).toBeNull();
    expect(within(block).getByText('선택됨')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /상품선택완료/ }));

    expect(onPick).toHaveBeenCalledWith([
      expect.objectContaining({ variantId: 'v1', masterId: 'm1', quantity: 1 }),
    ]);
  });

  it('하나 고르기에서는 추천 줄을 고르면 바로 넘긴다', async () => {
    const user = userEvent.setup();
    const onPick = jest.fn();
    render(
      <ProductPicker
        multi={false}
        initialKeyword=""
        recommended={{ heading: HEADING, items }}
        onPick={onPick}
        onClose={jest.fn()}
      />
    );

    await user.click(
      screen.getByRole('button', { name: '추천 상품 둘 선택하기' })
    );

    expect(onPick).toHaveBeenCalledWith([
      expect.objectContaining({ variantId: 'v2', masterId: 'm2' }),
    ]);
  });

  it('이미 연결된 품목은 이미 연결됨으로 보이고 고를 수 없다', () => {
    render(
      <ProductPicker
        multi
        initialKeyword=""
        recommended={{ heading: HEADING, items }}
        linkedVariantIds={['v1']}
        onPick={jest.fn()}
        onClose={jest.fn()}
      />
    );

    const block = screen.getByRole('region', { name: HEADING });

    expect(within(block).getByText('이미 연결됨')).toBeTruthy();
    expect(
      within(block).queryByRole('button', { name: '추천 상품 하나 선택하기' })
    ).toBeNull();
    expect(
      within(block).getByRole('button', { name: '추천 상품 둘 선택하기' })
    ).toBeTruthy();
  });

  it('검색하면 추천 영역이 사라진다', async () => {
    const user = userEvent.setup();
    render(
      <ProductPicker
        multi
        initialKeyword=""
        recommended={{ heading: HEADING, items }}
        onPick={jest.fn()}
        onClose={jest.fn()}
      />
    );

    await user.type(screen.getByLabelText('상품명'), '샴푸');
    await user.click(screen.getByRole('button', { name: /검색/ }));

    expect(screen.queryByRole('region', { name: HEADING })).toBeNull();
    expect(mockMasters).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '샴푸' })
    );
  });

  it('추천이 0개면 영역이 없다', () => {
    render(
      <ProductPicker
        multi
        initialKeyword=""
        recommended={{ heading: HEADING, items: [] }}
        onPick={jest.fn()}
        onClose={jest.fn()}
      />
    );

    expect(screen.queryByText(HEADING)).toBeNull();
  });

  it('recommended 를 넘기지 않으면 추천 영역이 없다', () => {
    render(
      <ProductPicker
        multi
        initialKeyword=""
        onPick={jest.fn()}
        onClose={jest.fn()}
      />
    );

    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByText('검색된 상품이 없습니다.')).toBeTruthy();
  });
});
