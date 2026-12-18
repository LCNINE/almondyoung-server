import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  groupCalls,
  page,
  renderStock,
  sku,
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
    for (const name of [
      '재고있는상품만표시',
      '안정재고있는상품만표시',
      '마이너스재고상품만표시',
      '미발송없는상품만표시',
    ])
      expect(screen.getByRole('button', { name })).toBeDisabled();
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
    expect(items.length).toBeGreaterThan(5);
    items.forEach((item) => expect(item).toBeDisabled());
  });

  it('지원하지 않는 검색 기준·옵션 검색·합계 버튼은 꺼져 있다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('button', { name: '검색 기준' }));
    expect(screen.getByRole('option', { name: /바코드번호/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /상품명/ })).not.toBeDisabled();
    expect(screen.getByLabelText('옵션 검색')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '+ 키워드 검색 추가' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '합계수량, 합계금액 보기' })
    ).toBeDisabled();
  });

  it('정렬은 오른쪽 셀렉터로 열리고 아직 바꿀 수 없다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    for (const name of ['상품정렬', '상품내 옵션정렬']) {
      const sort = screen.getByRole('button', { name });
      expect(sort).toHaveAttribute('aria-haspopup', 'listbox');
      expect(sort).toHaveTextContent(name);

      fireEvent.click(sort);
      const list = screen.getByRole('listbox', { name: `${name} 목록` });
      expect(
        within(list).getByRole('option', { name: new RegExp(name) })
      ).toHaveAttribute('aria-selected', 'true');
      const off = within(list)
        .getAllByRole('option')
        .filter((o) => o.hasAttribute('disabled'));
      expect(off.length).toBeGreaterThan(0);
      for (const option of off)
        expect(option).toHaveAttribute('title', '아직 지원하지 않아요');
      expect(within(list).getAllByRole('option')).toHaveLength(off.length + 1);
      fireEvent.click(sort);
    }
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

    expect(await screen.findByText('찾는 상품이 없어요')).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('button', { name: '엑셀 다운로드' }));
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
