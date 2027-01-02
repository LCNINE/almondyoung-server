import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  groupCalls,
  page,
  renderStock,
  sku,
  stationPrefs,
} from './__fixtures__/renderStock';

const reply =
  (data = [group()], total = data.length) =>
  (call: { path: string }) =>
    call.path.startsWith('/inventory/stocks/summary/by-group')
      ? page(data, total)
      : {};

describe('2-① 재고 현황 목록', () => {
  it('들어오면 창고의 첫 쪽을 불러 상품과 옵션을 보여 준다', async () => {
    const { calls } = renderStock(reply());

    const list = await screen.findByRole('region', { name: '재고 목록' });
    expect(
      within(list).getByText('프로 엣지 반영구 디자인 펜슬')
    ).toBeInTheDocument();
    expect(within(list).getByText('화이트')).toBeInTheDocument();
    expect(within(list).getByText('C-03-11')).toBeInTheDocument();
    expect(within(list).getByText('3 개')).toBeInTheDocument();
    expect(groupCalls(calls)[0].path).toBe(
      '/inventory/stocks/summary/by-group?warehouseId=w-1&page=1&limit=20'
    );
  });

  it('검색어를 넣고 검색하면 그 검색어로 1쪽을 다시 부른다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '펜슬' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain(
        'search=%ED%8E%9C%EC%8A%AC'
      )
    );
  });

  it('표기 방식을 누르면 1쪽부터 다시 부르고, 서버가 못 거르는 방식은 꺼져 있다', async () => {
    const { calls } = renderStock(reply([group()], 60));
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain('page=2')
    );

    fireEvent.click(screen.getByRole('button', { name: '안정재고미만만표시' }));

    await waitFor(() => {
      const path = groupCalls(calls).at(-1)!.path;
      expect(path).toContain('queue=below_safety_stock');
      expect(path).toContain('page=1');
    });
    expect(
      screen.getByRole('button', { name: '안정재고미만만표시' })
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('표기 방식 일곱 개가 모두 눌리고 서버 값으로 실린다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    const all = [
      ['재고있는상품만표시', 'in_stock'],
      ['재고없는상품만표시', 'out_of_stock'],
      ['안정재고있는상품만표시', 'has_safety_stock'],
      ['안정재고미만만표시', 'below_safety_stock'],
      ['마이너스재고상품만표시', 'negative'],
      ['미발송있는상품만표시', 'unshipped'],
      ['미발송없는상품만표시', 'no_unshipped'],
    ];

    for (const [name, queue] of all) {
      const button = screen.getByRole('button', { name });
      expect(button).not.toBeDisabled();

      fireEvent.click(button);

      expect(button).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() =>
        expect(
          new URLSearchParams(groupCalls(calls).at(-1)!.path.split('?')[1])
            .get('queue')
            ?.split(',')
        ).toContain(queue)
      );

      fireEvent.click(button);

      expect(button).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('안정재고보다 적은 옵션 줄은 연한 빨간색이다', async () => {
    renderStock(reply([group({ skus: [sku({ belowSafetyStock: true })] })]));

    const name = await screen.findByText('화이트');
    expect(name.closest('.so')).toHaveClass('low');
  });

  it('선택된 옵션 설정 메뉴는 열리지만 항목은 모두 꺼져 있다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(
      screen.getAllByRole('button', { name: '선택된 옵션 설정' })[0]
    );

    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      '옵션위치수정',
      '재고연동사용',
      '재고연동미사용',
      '옵션삭제',
    ]);
    items.forEach((item) => expect(item).toBeDisabled());
  });

  it('검색 기준 다섯 개를 모두 고를 수 있고 고른 기준이 검색에 실린다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    const all = [
      ['통합검색', 'all'],
      ['상품명', 'name'],
      ['바코드번호', 'barcode'],
      ['위치(포함)', 'location'],
      ['공급처', 'supplier'],
    ];
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '펜' },
    });

    for (const [name, value] of all) {
      fireEvent.click(screen.getByRole('button', { name: '검색 기준' }));
      const option = screen.getByRole('option', {
        name: new RegExp(name.replace(/[()]/g, '\\$&')),
      });
      expect(option).not.toBeDisabled();

      fireEvent.click(option);
      fireEvent.click(screen.getByRole('button', { name: '검색' }));

      await waitFor(() => {
        const params = new URLSearchParams(
          groupCalls(calls).at(-1)!.path.split('?')[1]
        );
        expect(params.get('searchBy') ?? 'all').toBe(value);
      });
    }
  });

  it('키워드 검색 추가로 두 번째 줄을 열고 닫으면 두 번째 값이 요청에서 빠진다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    const add = screen.getByRole('button', { name: '+ 키워드 검색 추가' });
    expect(add).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('두 번째 검색어')).toBeNull();

    fireEvent.click(add);

    expect(add).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: '두 번째 검색 기준' }));
    fireEvent.click(screen.getByRole('option', { name: /위치\(포함\)/ }));
    fireEvent.change(screen.getByLabelText('두 번째 검색어'), {
      target: { value: 'C-03' },
    });
    fireEvent.keyDown(screen.getByLabelText('두 번째 검색어'), {
      key: 'Enter',
    });
    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('search2')).toBe('C-03');
      expect(params.get('searchBy2')).toBe('location');
    });

    fireEvent.click(add);

    expect(screen.queryByLabelText('두 번째 검색어')).toBeNull();
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).not.toContain('search2')
    );
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(groupCalls(calls).at(-1)!.path).not.toContain('search2');
  });

  it('옵션 검색 두 칸은 Enter 와 검색 버튼으로 실린다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    const first = screen.getByLabelText('옵션 검색');
    const second = screen.getByLabelText('옵션 검색 추가');
    expect(first).not.toBeDisabled();
    expect(second).not.toBeDisabled();

    fireEvent.change(first, { target: { value: '화이트' } });
    fireEvent.keyDown(first, { key: 'Enter' });
    await waitFor(() =>
      expect(
        new URLSearchParams(groupCalls(calls).at(-1)!.path.split('?')[1]).get(
          'optionSearch'
        )
      ).toBe('화이트')
    );

    fireEvent.change(second, { target: { value: '대' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('optionSearch')).toBe('화이트');
      expect(params.get('optionSearch2')).toBe('대');
    });
  });

  it('합계 버튼을 누르면 그 자리에 재고 금액과 수량 합계가 보인다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(
      screen.getByRole('button', { name: '합계수량, 합계금액 보기' })
    );

    expect(
      screen.queryByRole('button', { name: '합계수량, 합계금액 보기' })
    ).toBeNull();
    expect(
      screen.getByText('재고금액합계(원가*수량) : 3,000원')
    ).toBeInTheDocument();
    expect(screen.getByText('재고수량합계 : 5개')).toBeInTheDocument();
  });

  it('원가를 볼 권한이 없으면 재고 금액 합계 없이 수량 합계만 보인다', async () => {
    const data = page([group()]);
    renderStock((call) =>
      call.path.startsWith('/inventory/stocks/summary/by-group')
        ? { ...data, summary: { ...data.summary, totalCostAmount: null } }
        : {}
    );
    await screen.findByText('화이트');

    fireEvent.click(
      screen.getByRole('button', { name: '합계수량, 합계금액 보기' })
    );

    expect(screen.getByText('재고수량합계 : 5개')).toBeInTheDocument();
    expect(screen.queryByText(/재고금액합계/)).toBeNull();
  });

  it('정렬은 모든 값을 고를 수 있고 고르면 1쪽부터 다시 부른다', async () => {
    const { calls } = renderStock(reply([group()], 60));
    await screen.findByText('화이트');
    const pick = async (
      label: string,
      name: string,
      key: string,
      value: string | null
    ) => {
      fireEvent.click(screen.getByRole('button', { name: '2' }));
      await waitFor(() =>
        expect(groupCalls(calls).at(-1)?.path).toContain('page=2')
      );
      fireEvent.click(screen.getByRole('button', { name: label }));
      const list = screen.getByRole('listbox', { name: `${label} 목록` });
      const option = within(list).getByRole('option', {
        name: new RegExp(`^${name.replace(/[()*]/g, '\\$&')}`),
      });
      expect(option).not.toBeDisabled();

      fireEvent.click(option);

      await waitFor(() => {
        const params = new URLSearchParams(
          groupCalls(calls).at(-1)!.path.split('?')[1]
        );
        expect(params.get(key)).toBe(value);
        expect(params.get('page')).toBe('1');
      });
    };
    const sorts = [
      ['상품명(오름)', 'name_asc'],
      ['상품명(내림)', 'name_desc'],
      ['등록일(오름)', 'registered_asc'],
      ['등록일(내림)', 'registered_desc'],
      ['공급처(오름)', 'supplier_asc'],
      ['상품코드(오름)', 'code_asc'],
      ['상품코드(내림)', 'code_desc'],
      ['옵션현재재고(오름)', 'option_stock_asc'],
      ['옵션현재재고(내림)', 'option_stock_desc'],
      ['상품현재재고(오름)', 'product_stock_asc'],
      ['상품현재재고(내림)', 'product_stock_desc'],
      ['미발송수량순(오름)', 'unshipped_asc'],
      ['미발송수량순(내림)', 'unshipped_desc'],
    ];
    const optionSorts = [
      ['옵션명(오름)', 'name_asc'],
      ['옵션명(내림)', 'name_desc'],
      ['옵션등록일(오름)', 'registered_asc'],
      ['옵션등록일(내림)', 'registered_desc'],
      ['현재재고(오름)', 'stock_asc'],
      ['현재재고(내림)', 'stock_desc'],
      ['바코드번호(오름)', 'barcode_asc'],
      ['바코드번호(내림)', 'barcode_desc'],
    ];

    for (const [name, value] of sorts)
      await pick('상품정렬', name, 'sort', value);

    await pick('상품정렬', '상품정렬', 'sort', null);

    for (const [name, value] of optionSorts)
      await pick('상품내 옵션정렬', name, 'optionSort', value);

    fireEvent.click(screen.getByRole('button', { name: '상품내 옵션정렬' }));
    expect(screen.queryByRole('option', { name: /사이즈정렬순서/ })).toBeNull();
  });

  it('확장필터의 공급처·판매상태·품절여부·날짜가 검색 때 실린다', async () => {
    const { calls } = renderStock((call) =>
      call.path === '/inventory/stocks/summary/suppliers'
        ? {
            data: [
              { id: 's-1', name: '미곤' },
              { id: 's-2', name: '대한' },
            ],
          }
        : reply()(call)
    );
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));

    expect(screen.queryByText('관리등급')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '전체공급처' }));
    expect(
      within(screen.getByRole('listbox', { name: '전체공급처 목록' }))
        .getAllByRole('option')
        .map((o) => o.textContent?.replace('✓', ''))
    ).toEqual(['전체공급처', '미곤', '대한']);
    fireEvent.click(screen.getByRole('option', { name: /대한/ }));
    fireEvent.click(screen.getByRole('button', { name: '판매상태' }));
    expect(
      within(screen.getByRole('listbox', { name: '판매상태 목록' }))
        .getAllByRole('option')
        .map((o) => o.textContent?.replace('✓', ''))
    ).toEqual(['판매상태', '판매중', '미판매']);
    fireEvent.click(screen.getByRole('option', { name: /미판매/ }));
    fireEvent.click(screen.getByRole('button', { name: '전체품절여부' }));
    expect(
      within(screen.getByRole('listbox', { name: '전체품절여부 목록' }))
        .getAllByRole('option')
        .map((o) => o.textContent?.replace('✓', ''))
    ).toEqual(['전체품절여부', '미품절', '일부품절', '전체품절']);
    fireEvent.click(screen.getByRole('option', { name: /일부품절/ }));
    const dates = [
      ['상품등록일자 시작', 'registeredFrom', '2026-12-01'],
      ['상품등록일자 끝', 'registeredTo', '2026-12-10'],
      ['입고예정일 시작', 'restockFrom', '2026-12-20'],
      ['입고예정일 끝', 'restockTo', '2026-12-31'],
    ];
    for (const [label, , value] of dates) {
      expect(screen.getByLabelText(label)).not.toBeDisabled();
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    expect(groupCalls(calls).at(-1)!.path).not.toContain('supplierId');

    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('supplierId')).toBe('s-2');
      expect(params.get('saleStatus')).toBe('not_on_sale');
      expect(params.get('soldOut')).toBe('partial');
      for (const [, key, value] of dates) expect(params.get(key)).toBe(value);
    });
  });

  it('날짜 범위를 지우면 검색에 날짜가 실리지 않는다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));
    expect(
      screen.queryByRole('button', { name: '상품등록일자 지우기' })
    ).toBeNull();

    fireEvent.change(screen.getByLabelText('상품등록일자 시작'), {
      target: { value: '2026-12-21' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: '상품등록일자 지우기' })
    );
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    expect(screen.getByLabelText('상품등록일자 시작')).toHaveValue('');
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).not.toContain('registeredFrom')
    );
  });

  it('초기화는 검색칸·확장필터·표기 방식을 비우고 전체 목록을 다시 띄운다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '브러쉬' },
    });
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));
    fireEvent.change(screen.getByLabelText('상품등록일자 시작'), {
      target: { value: '2026-12-21' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    fireEvent.click(screen.getByRole('button', { name: '재고없는상품만표시' }));
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).toContain('queue=out_of_stock')
    );

    fireEvent.click(screen.getByRole('button', { name: '초기화' }));

    expect(screen.getByLabelText('검색어')).toHaveValue('');
    expect(screen.getByLabelText('상품등록일자 시작')).toHaveValue('');
    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('search')).toBeNull();
      expect(params.get('registeredFrom')).toBeNull();
      expect(params.get('queue')).toBeNull();
      expect(params.get('page')).toBe('1');
    });
  });

  it('공급처 목록이 비어도 전체공급처 하나로 보인다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));

    fireEvent.click(screen.getByRole('button', { name: '전체공급처' }));

    expect(
      within(screen.getByRole('listbox', { name: '전체공급처 목록' }))
        .getAllByRole('option')
        .map((o) => o.textContent?.replace('✓', ''))
    ).toEqual(['전체공급처']);
  });

  it('저장된 조건의 공급처가 목록에 없으면 필터에서 빼고 전체공급처로 보인다', async () => {
    const prefs = stationPrefs();
    prefs.set(
      'stock.savedSearches',
      JSON.stringify([
        {
          name: '옛 공급처',
          how: 'all',
          q: '',
          filters: [],
          ext: { supplierId: 's-9' },
        },
      ])
    );
    const { calls } = renderStock(
      (call) =>
        call.path === '/inventory/stocks/summary/suppliers'
          ? { data: [{ id: 's-1', name: '미곤' }] }
          : reply()(call),
      { prefs }
    );
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '옛 공급처' }));

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '전체공급처' })
      ).toHaveTextContent('전체공급처')
    );
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).not.toContain('supplierId')
    );
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(groupCalls(calls).at(-1)!.path).not.toContain('supplierId');
  });

  it('공급처 목록을 못 불러오면 저장된 공급처를 선택한 공급처로 보여 준다', async () => {
    const prefs = stationPrefs();
    prefs.set(
      'stock.savedSearches',
      JSON.stringify([
        {
          name: '옛 공급처',
          how: 'all',
          q: '',
          filters: [],
          ext: { supplierId: 's-9' },
        },
      ])
    );
    const { calls } = renderStock(
      (call) => {
        if (call.path === '/inventory/stocks/summary/suppliers')
          throw new Error('공급처 목록 실패');

        return reply()(call);
      },
      { prefs }
    );
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '옛 공급처' }));

    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).toContain('supplierId=s-9')
    );
    expect(
      screen.getByRole('button', { name: '전체공급처' })
    ).toHaveTextContent('선택한 공급처');
  });

  const savedSupplierPrefs = () => {
    const prefs = stationPrefs();
    prefs.set(
      'stock.savedSearches',
      JSON.stringify([
        {
          name: '옛 공급처',
          how: 'all',
          q: '',
          filters: [],
          ext: { supplierId: 's-9' },
        },
      ])
    );

    return prefs;
  };

  const supplierCalls = (calls: Array<{ path: string }>) =>
    calls.filter((c) => c.path === '/inventory/stocks/summary/suppliers');

  it('공급처 목록을 다시 받는 중이면 저장된 공급처를 지우지 않고 선택한 공급처로 보여 준다', async () => {
    let second = false;
    const { calls, queryClient } = renderStock(
      (call) => {
        if (call.path !== '/inventory/stocks/summary/suppliers')
          return reply()(call);
        if (second) return new Promise(() => {});

        second = true;

        return { data: [{ id: 's-1', name: '미곤' }] };
      },
      { prefs: savedSupplierPrefs() }
    );
    await screen.findByText('화이트');
    await waitFor(() => expect(supplierCalls(calls)).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));
    void queryClient.invalidateQueries({ queryKey: ['stock-suppliers'] });
    await waitFor(() => expect(supplierCalls(calls)).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '옛 공급처' }));

    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).toContain('supplierId=s-9')
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(groupCalls(calls).at(-1)!.path).toContain('supplierId=s-9');
    expect(
      screen.getByRole('button', { name: '전체공급처' })
    ).toHaveTextContent('선택한 공급처');
  });

  it('공급처 목록을 다시 받다 실패하면 저장된 공급처를 지우지 않는다', async () => {
    let second = false;
    const { calls, queryClient } = renderStock(
      (call) => {
        if (call.path !== '/inventory/stocks/summary/suppliers')
          return reply()(call);
        if (second) throw new Error('공급처 목록 실패');

        second = true;

        return { data: [{ id: 's-1', name: '미곤' }] };
      },
      { prefs: savedSupplierPrefs() }
    );
    await screen.findByText('화이트');
    await waitFor(() => expect(supplierCalls(calls)).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));
    await queryClient
      .invalidateQueries({ queryKey: ['stock-suppliers'] })
      .catch(() => {});
    await waitFor(() =>
      expect(queryClient.getQueryState(['stock-suppliers'])?.status).toBe(
        'error'
      )
    );

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '옛 공급처' }));

    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).toContain('supplierId=s-9')
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(groupCalls(calls).at(-1)!.path).toContain('supplierId=s-9');
    expect(
      screen.getByRole('button', { name: '전체공급처' })
    ).toHaveTextContent('선택한 공급처');
  });

  it('저장된 조건에 확장필터 값이 있으면 확장필터를 펼쳐 보여 준다', async () => {
    const prefs = stationPrefs();
    prefs.set(
      'stock.savedSearches',
      JSON.stringify([
        {
          name: '판매중만',
          how: 'all',
          q: '',
          filters: [],
          ext: { saleStatus: 'on_sale' },
        },
      ])
    );
    renderStock(reply(), { prefs });
    await screen.findByText('화이트');
    expect(screen.getByRole('button', { name: '확장필터' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '판매중만' }));

    expect(screen.getByRole('button', { name: '확장필터' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: '판매상태' })).toHaveTextContent(
      '판매중'
    );
  });

  it('저장된 조건에 확장필터와 정렬까지 담긴다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '확장필터' }));
    fireEvent.click(screen.getByRole('button', { name: '판매상태' }));
    fireEvent.click(screen.getByRole('option', { name: /판매중/ }));
    fireEvent.click(screen.getByRole('button', { name: '상품정렬' }));
    fireEvent.click(screen.getByRole('option', { name: /상품코드\(내림\)/ }));
    fireEvent.click(screen.getByRole('button', { name: '검색조건저장' }));
    fireEvent.change(screen.getByLabelText('조건 이름'), {
      target: { value: '판매중' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.click(screen.getByRole('button', { name: '판매상태' }));
    fireEvent.click(screen.getByRole('option', { name: /^판매상태/ }));
    fireEvent.click(screen.getByRole('button', { name: '상품정렬' }));
    fireEvent.click(screen.getByRole('option', { name: /^상품정렬/ }));
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)!.path).not.toContain('sort=')
    );

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '판매중' }));

    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('saleStatus')).toBe('on_sale');
      expect(params.get('sort')).toBe('code_desc');
    });
    expect(screen.getByRole('button', { name: '판매상태' })).toHaveTextContent(
      '판매중'
    );
    expect(screen.getByRole('button', { name: '상품정렬' })).toHaveTextContent(
      '상품코드(내림)'
    );
  });

  it('검색조건을 저장하면 저장된 조건에서 다시 고를 수 있다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '글러브' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색조건저장' }));
    fireEvent.change(screen.getByLabelText('조건 이름'), {
      target: { value: '장갑' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '' },
    });

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '장갑' }));

    expect(screen.getByLabelText('검색어')).toHaveValue('글러브');
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain(
        'search=%EA%B8%80%EB%9F%AC%EB%B8%8C'
      )
    );
  });

  it('저장된 조건에 검색 기준·두 번째 키워드·옵션 검색까지 담긴다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '검색 기준' }));
    fireEvent.click(screen.getByRole('option', { name: /상품명/ }));
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '펜슬' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ 키워드 검색 추가' }));
    fireEvent.change(screen.getByLabelText('두 번째 검색어'), {
      target: { value: 'A-01' },
    });
    fireEvent.change(screen.getByLabelText('옵션 검색'), {
      target: { value: '화이트' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색조건저장' }));
    fireEvent.change(screen.getByLabelText('조건 이름'), {
      target: { value: '펜슬' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 키워드 검색 추가' }));
    fireEvent.change(screen.getByLabelText('옵션 검색'), {
      target: { value: '' },
    });

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '펜슬' }));

    expect(screen.getByLabelText('두 번째 검색어')).toHaveValue('A-01');
    expect(screen.getByLabelText('옵션 검색')).toHaveValue('화이트');
    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('searchBy')).toBe('name');
      expect(params.get('search2')).toBe('A-01');
      expect(params.get('optionSearch')).toBe('화이트');
    });
  });

  it('옛 저장분의 검색 기준 이름과 없는 값은 빈 값으로 읽는다', async () => {
    const prefs = stationPrefs();
    prefs.set(
      'stock.savedSearches',
      JSON.stringify([{ name: '옛것', how: '상품명', q: '펜', filters: [] }])
    );
    const { calls } = renderStock(reply(), { prefs });
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '옛것' }));

    await waitFor(() => {
      const params = new URLSearchParams(
        groupCalls(calls).at(-1)!.path.split('?')[1]
      );
      expect(params.get('searchBy')).toBe('name');
      expect(params.get('search')).toBe('펜');
      expect(params.has('search2')).toBe(false);
      expect(params.has('optionSearch')).toBe(false);
    });
  });

  it('같은 이름으로 저장하면 덮어쓸지 묻고, 취소하면 그대로 둔다', async () => {
    const { calls } = renderStock(reply());
    await screen.findByText('화이트');
    const save = (keyword: string) => {
      fireEvent.change(screen.getByLabelText('검색어'), {
        target: { value: keyword },
      });
      fireEvent.click(screen.getByRole('button', { name: '검색조건저장' }));
      fireEvent.change(screen.getByLabelText('조건 이름'), {
        target: { value: '장갑' },
      });
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
    };

    save('글러브');
    save('니트릴');
    expect(
      screen.getByText("'장갑' 조건을 지금 검색조건으로 덮어쓸까요?")
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '장갑' }));
    expect(screen.getByLabelText('검색어')).toHaveValue('글러브');

    save('니트릴');
    fireEvent.click(screen.getByRole('button', { name: '덮어쓰기' }));
    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    expect(screen.getAllByRole('menuitem', { name: '장갑' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: '장갑' }));
    expect(screen.getByLabelText('검색어')).toHaveValue('니트릴');
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain(
        `search=${encodeURIComponent('니트릴')}`
      )
    );
  });

  it('저장된 조건의 × 로 그 조건만 지운다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');
    for (const name of ['장갑', '펜슬']) {
      fireEvent.click(screen.getByRole('button', { name: '검색조건저장' }));
      fireEvent.change(screen.getByLabelText('조건 이름'), {
        target: { value: name },
      });
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
    }

    fireEvent.click(screen.getByRole('button', { name: '저장된 조건' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '장갑 조건 지우기' }));

    expect(screen.queryByRole('menuitem', { name: '장갑' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '펜슬' })).toBeInTheDocument();
    expect(screen.getByText("'장갑' 조건을 지웠어요")).toBeInTheDocument();
  });

  it('찾는 상품이 없으면 안내한다', async () => {
    renderStock(reply([]));

    expect(
      await screen.findByText('조건에 맞는 상품이 없어요')
    ).toBeInTheDocument();
  });

  it('입출고 목록 메뉴와 Esc 로 화면을 옮긴다', async () => {
    const { router } = renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('button', { name: '입출고 목록' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/stock/log')
    );
  });

  it('Esc 를 누르면 첫 메뉴로 돌아간다', async () => {
    const { router } = renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('한글 조합 중 Esc 는 화면을 떠나지 않는다', async () => {
    const { router } = renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });

    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/stock');
  });

  it('메뉴가 열려 있으면 Esc 는 메뉴만 닫는다', async () => {
    const { router } = renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getAllByRole('button', { name: /선택된 옵션 설정/ })[0]);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(router.state.location.pathname).toBe('/stock');
  });

  it('그룹 없는 같은 이름 상품이 둘이면 둘 다 따로 보인다', async () => {
    renderStock(
      reply([
        group({
          groupId: null,
          groupName: '같은 이름',
          skus: [sku({ skuId: 'a', skuName: '가' })],
        }),
        group({
          groupId: null,
          groupName: '같은 이름',
          skus: [sku({ skuId: 'b', skuName: '나' })],
        }),
      ])
    );

    expect(await screen.findByText('가')).toBeInTheDocument();
    expect(screen.getByText('나')).toBeInTheDocument();
    expect(document.querySelectorAll('.sr')).toHaveLength(2);
  });

  it('보던 쪽이 결과보다 뒤면 마지막 쪽으로 다시 부른다', async () => {
    let total = 60;
    const { calls } = renderStock((call) =>
      call.path.startsWith('/inventory/stocks/summary/by-group')
        ? page(call.path.includes('page=1') ? [group()] : [], total)
        : {}
    );
    await screen.findByText('화이트');
    total = 1;
    fireEvent.click(screen.getByRole('button', { name: '3' }));

    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain('page=1')
    );
    expect(await screen.findByText('화이트')).toBeInTheDocument();
  });
});

describe('바코드 인쇄 메뉴의 인쇄대기', () => {
  const queued = (call: { path: string }) =>
    call.path.startsWith('/inventory/label-queue?')
      ? { lines: ['q1', 'q2', 'q3', 'q4'].map((id) => ({ id })) }
      : reply()(call);

  it('인쇄대기에 추가와 대기 줄 수가 붙은 목록 항목이 있다', async () => {
    renderStock(queued);
    await screen.findByText('화이트');

    fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);

    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByRole('menuitem', { name: '인쇄대기에 추가' })
    ).toBeEnabled();
    expect(
      await within(menu).findByRole('menuitem', { name: '인쇄대기 목록 4' })
    ).toBeEnabled();
  });

  it('고른 옵션 없이 인쇄대기에 추가를 누르면 먼저 고르라고 알린다', async () => {
    renderStock(queued);
    await screen.findByText('화이트');

    fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: '인쇄대기에 추가' }));

    expect(
      await screen.findByText('먼저 인쇄할 상품을 선택해 주세요')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '인쇄대기에 추가' })
    ).toBeNull();
  });
});
