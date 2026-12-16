import 'fake-indexeddb/auto';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  flash,
  press,
  scan,
  typeHuman,
} from '../outbound/__fixtures__/renderStation';
import {
  AWAITING,
  PARTIAL,
  READY,
  listed,
  setupReturns,
} from './__fixtures__/renderReturns';
import type { FakeReturn } from './__fixtures__/returnsServer';

vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));

const SUCCESS_HZ = 1760;

const region = () => screen.getByRole('region', { name: '반품 검수' });
const bar = () => within(screen.getByRole('toolbar', { name: '기능키' }));
const list = () => screen.getByRole('list', { name: '이 반품에 든 상품' });
const side = () => screen.getByRole('region', { name: '방금 찍은 상품' });

function itemRow(itemId: string): HTMLElement {
  const found = list().querySelector<HTMLElement>(
    `li[data-item-id="${itemId}"]`
  );
  if (!found) throw new Error(`row ${itemId} not found`);

  return found;
}

const countOf = (itemId: string) =>
  itemRow(itemId).querySelector('[data-col="count"]')?.textContent ?? '';
const marksOf = (itemId: string) =>
  itemRow(itemId).querySelector('[data-col="marks"]')?.textContent ?? '';
const progress = () => screen.getByRole('status', { name: '진행' });

async function opened() {
  const found = await screen.findByRole('region', { name: '반품 검수' });
  await act(async () => {});

  return found;
}

async function openReturn(orderNo: string) {
  await listed();
  const row = screen
    .getAllByRole('option')
    .find((option) => option.getAttribute('data-order-no') === orderNo);
  if (!row) throw new Error(`row ${orderNo} not found`);

  fireEvent.click(within(row).getByRole('button'));

  return opened();
}

async function openByScan(barcode: string) {
  await listed();
  scan(barcode);

  return opened();
}

const TWO: FakeReturn = {
  id: 'cr-5',
  orderNo: 'O-1005',
  customerName: '한가람',
  status: 'expected',
  requestedAt: '2026-10-23T01:00:00.000Z',
  lines: [
    {
      id: 'crl-5a',
      productName: '실크 앰플',
      items: [
        {
          id: 'cri-5a',
          skuName: '실크 앰플',
          expectedQty: 2,
          barcodes: ['8805001'],
          imageFileIds: ['f-silk'],
        },
      ],
    },
    {
      id: 'crl-5b',
      productName: '브라운 크림',
      items: [
        {
          id: 'cri-5b',
          skuName: '브라운 크림',
          expectedQty: 1,
          barcodes: ['8805002'],
        },
      ],
    },
  ],
};

const TWIN_SKU: FakeReturn = {
  id: 'cr-7',
  orderNo: 'O-1007',
  customerName: '정하늘',
  status: 'expected',
  requestedAt: '2026-10-24T01:00:00.000Z',
  lines: [
    {
      id: 'crl-7a',
      productName: '염색 세트',
      items: [
        {
          id: 'cri-7a',
          skuName: '컬러크림 5N',
          expectedQty: 1,
          barcodes: ['8807005'],
        },
      ],
    },
    {
      id: 'crl-7b',
      productName: '컬러크림 5N',
      items: [
        {
          id: 'cri-7b',
          skuName: '컬러크림 5N',
          expectedQty: 1,
          barcodes: ['8807005'],
        },
      ],
    },
  ],
};

describe('반품 사유와 메모', () => {
  it('판매자 부담 띠와 고객 메모, 고객 이름이 머리에 보인다', async () => {
    setupReturns({ returns: [PARTIAL] });
    await openReturn('O-1002');

    expect(
      within(region()).getByText('반품 · 이서* 님이 보낸 상자')
    ).toBeInTheDocument();
    expect(within(region()).getByText('오배송 · 판매자 부담')).toHaveClass(
      'bg-[#fff7e6]',
      'text-[#9a681c]'
    );
    expect(
      within(region()).getByText(`메모: ${PARTIAL.note}`)
    ).toBeInTheDocument();
  });

  it.each([null, ''])('메모가 %p 이면 메모 줄이 없다', async (note) => {
    setupReturns({ returns: [{ ...PARTIAL, note }] });
    await openReturn('O-1002');

    expect(within(region()).queryByText(/^메모:/)).toBeNull();
  });
});

describe('찍기', () => {
  it('찍으면 줄과 머리의 찍은 수가 늘고, 오른쪽에 방금 찍은 상품과 양품으로 셌어요', async () => {
    const { beeps } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    expect(screen.getByText('상품을 찍으세요')).toBeInTheDocument();
    expect(progress()).toHaveTextContent('0 / 3');

    scan('8805001');

    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));
    expect(progress()).toHaveTextContent('1 / 3');
    expect(itemRow('cri-5a')).toHaveAttribute('aria-current', 'true');
    expect(within(side()).getByText('실크 앰플')).toBeInTheDocument();
    expect(within(side()).getByText('양품으로 셌어요')).toBeInTheDocument();
    expect(marksOf('cri-5a')).toBe('8805001 · 양품 1 · 불량 0');
    expect(beeps.at(-1)?.frequency).toBe(SUCCESS_HZ);
  });

  it('다 찍으면 모두 찍었어요와 검수 끝내기 버튼', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    scan('8805001');
    scan('8805002');

    expect(await screen.findByText('모두 찍었어요')).toBeInTheDocument();
    expect(
      within(side()).getByRole('button', { name: /검수 끝내기/ })
    ).toBeInTheDocument();
    expect(
      within(side()).getByText('누르면 환불 요청까지 진행돼요')
    ).toBeInTheDocument();
  });

  it('없는 상품은 이 반품에 없는 상품이에요와 오류음, 수 그대로', async () => {
    setupReturns({ returns: [TWO, PARTIAL] });
    await openReturn('O-1005');
    scan('8801002');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이 반품에 없는 상품이에요'
    );
    expect(flash()).toBe('error');
    expect(progress()).toHaveTextContent('0 / 3');
  });

  it('다 찍은 상품을 또 찍으면 세지 않고 그 줄만 고른다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805002');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));
    scan('8805002');

    await waitFor(() =>
      expect(itemRow('cri-5b')).toHaveAttribute('aria-current', 'true')
    );
    expect(countOf('cri-5b')).toBe('1 / 1');
    expect(progress()).toHaveTextContent('2 / 3');
  });

  it('같은 바코드 두 항목은 남은 수가 있는 줄부터 채운다', async () => {
    setupReturns({ returns: [TWIN_SKU] });
    await openReturn('O-1007');
    scan('8807005');
    await waitFor(() => expect(countOf('cri-7a')).toBe('1 / 1'));
    scan('8807005');

    await waitFor(() => expect(countOf('cri-7b')).toBe('1 / 1'));
    expect(itemRow('cri-7b')).toHaveAttribute('aria-current', 'true');
  });

  it('사진이 있으면 줄과 오른쪽에 그리고, 없으면 회색 상자', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    expect(itemRow('cri-5a').querySelector('img')).not.toBeNull();
    expect(side().querySelector('img')).not.toBeNull();
    expect(
      within(itemRow('cri-5b')).getByTestId('line-photo-empty')
    ).toBeInTheDocument();
  });
});

describe('불량·보류로 바꾸기', () => {
  it('F8 은 고르기를 열고 1 은 불량, 줄과 오른쪽이 바뀐다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    press('F8');

    expect(
      await screen.findByText('불량인지 보류인지 고르세요')
    ).toBeInTheDocument();
    expect(
      within(side()).getByRole('button', { name: /불량/ })
    ).toBeInTheDocument();
    expect(
      within(side()).getByRole('button', { name: /취소\s*Esc/ })
    ).toBeInTheDocument();

    await typeHuman(['1']);

    expect(marksOf('cri-5a')).toBe('8805001 · 양품 0 · 불량 1');
    expect(within(side()).getByText('불량으로 바꿨어요')).toBeInTheDocument();
    expect(
      within(side()).getByRole('button', { name: '양품으로 되돌리기' })
    ).toBeInTheDocument();
  });

  it('버튼으로 보류를 고르면 줄 설명에 보류가 붙고, 양품으로 되돌리기로 되돌린다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    fireEvent.click(
      within(side()).getByRole('button', { name: '불량으로 바꾸기' })
    );
    fireEvent.click(
      await within(side()).findByRole('button', { name: /보류 · CS 확인/ })
    );

    expect(marksOf('cri-5a')).toBe('8805001 · 양품 0 · 불량 0 · 보류 1');
    expect(within(side()).getByText('보류로 바꿨어요')).toBeInTheDocument();

    fireEvent.click(
      within(side()).getByRole('button', { name: '양품으로 되돌리기' })
    );

    expect(marksOf('cri-5a')).toBe('8805001 · 양품 1 · 불량 0');
  });

  it('고르기 중 Esc 는 고르기만 닫는다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));
    press('F8');
    await screen.findByText('불량인지 보류인지 고르세요');

    press('Escape');

    expect(await screen.findByText('상품을 찍으세요')).toBeInTheDocument();
    expect(region()).toBeInTheDocument();
    expect(marksOf('cri-5a')).toBe('8805001 · 양품 1 · 불량 0');
  });

  it('고르기 중 스캔은 고르기를 닫고 새로 세며, 결과가 새 상품에 붙지 않는다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));
    press('F8');
    await screen.findByText('불량인지 보류인지 고르세요');

    scan('8805002');

    await waitFor(() => expect(countOf('cri-5b')).toBe('1 / 1'));
    expect(screen.queryByText('불량인지 보류인지 고르세요')).toBeNull();
    await typeHuman(['1']);
    expect(marksOf('cri-5b')).toBe('8805002 · 양품 1 · 불량 0');
  });
});

describe('되돌리기와 손 입력', () => {
  it('F9 는 방금 찍은 것을 뺀다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    press('F9');

    await waitFor(() => expect(countOf('cri-5a')).toBe('0 / 2'));
  });

  it('↑↓ 로 줄을 고르고 숫자는 그 줄의 찍은 수, 기대보다 많으면 오류음', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    await typeHuman(['2']);
    expect(countOf('cri-5a')).toBe('2 / 2');

    await typeHuman(['ArrowDown', '3']);
    expect(flash()).toBe('error');
    expect(countOf('cri-5b')).toBe('0 / 1');

    await typeHuman(['1']);
    expect(countOf('cri-5b')).toBe('1 / 1');
    await typeHuman(['Backspace']);
    expect(countOf('cri-5b')).toBe('0 / 1');
  });

  it('줄을 누르면 그 줄을 고른다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    fireEvent.click(itemRow('cri-5b'));

    expect(itemRow('cri-5b')).toHaveAttribute('aria-current', 'true');
  });

  it('키 안내를 보이고 목록으로 나가면 지운다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    const hints = await waitFor(() => bar().getByLabelText('키 안내'));

    expect(hints).toHaveTextContent('↑↓상품 고르기0-9찍은 수⌫지우기');

    press('Escape');

    await waitFor(() => expect(bar().queryByLabelText('키 안내')).toBeNull());
  });
});

describe('이미 도착한 반품', () => {
  it('이미 도착한 수를 양품으로 채워 열고, 찍으면 새로 센다', async () => {
    setupReturns({ returns: [PARTIAL] });
    await openReturn('O-1002');

    expect(countOf('cri-2')).toBe('1 / 3');
    expect(marksOf('cri-2')).toBe('8801002 · 양품 1 · 불량 0');

    scan('8801002');

    await waitFor(() => expect(countOf('cri-2')).toBe('2 / 3'));
  });

  it('줄을 골라 이미 도착한 것을 불량으로 바꾼다', async () => {
    setupReturns({ returns: [READY] });
    await openReturn('O-1003');

    expect(screen.getByText('모두 찍었어요')).toBeInTheDocument();

    fireEvent.click(itemRow('cri-4'));
    press('F8');
    await screen.findByText('불량인지 보류인지 고르세요');
    await typeHuman(['1']);

    expect(marksOf('cri-4')).toBe('8801004 · 양품 1 · 불량 1');
  });

  it('미도착으로 닫힌 반품은 이미 도착한 만큼만 보이고 모두 찍었어요', async () => {
    setupReturns({ returns: [{ ...PARTIAL, missingClosed: true }] });
    await openReturn('O-1002');

    expect(screen.getByText('모두 찍었어요')).toBeInTheDocument();
    expect(countOf('cri-2')).toBe('1 / 1');
    expect(list().querySelector('li[data-item-id="cri-3"]')).toBeNull();

    scan('8801002');
    await typeHuman(['5']);

    expect(countOf('cri-2')).toBe('1 / 1');
  });
});

describe('목록에서 찍어 연 첫 스캔', () => {
  it('스캐너로 찍어 열면 그 한 개를 센 채로 연다', async () => {
    const { beeps } = setupReturns({ returns: [AWAITING] });
    await openByScan('8801001');

    await waitFor(() => expect(countOf('cri-1')).toBe('1 / 2'));
    expect(beeps.at(-1)?.frequency).toBe(SUCCESS_HZ);
  });

  it('검수만 남은 반품이면 세지 않고 고르기만 한다', async () => {
    setupReturns({ returns: [READY] });
    await openByScan('8801004');

    expect(countOf('cri-4')).toBe('2 / 2');
    expect(itemRow('cri-4')).toHaveAttribute('aria-current', 'true');
  });
});

describe('이 반품 나중에 하기', () => {
  it('찍은 게 없으면 바로 목록', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    press('Escape');

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '반품 검수' })).toBeNull()
    );
  });

  it('찍은 게 있으면 한 번 더 눌러야 버린다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    press('Escape');

    expect(
      await screen.findByText('한 번 더 누르면 찍은 것을 버려요')
    ).toBeInTheDocument();
    expect(region()).toBeInTheDocument();

    press('Escape');

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '반품 검수' })).toBeNull()
    );
  });
});

describe('보내기 — Task 4 로 옮길 옛 스펙', () => {
  it.todo('다 찍고 검수 끝내기 두 번 — 도착과 검수를 이어 보내고 목록에 결과');
  it.todo('교환이면 교환품 출고, 이미 보냈으면 확정만');
  it.todo('보류가 있으면 CS 확인으로 넘겨요');
  it.todo('덜 왔어요 — 도착만 보내고 남은 물건은 CS 가 정해요');
  it.todo('F10 이 렌더 전에 두 번 와도 한 번만 보낸다');
  it.todo('보내는 중엔 스캔·입력이 오류음');
  it.todo('결과를 모르는 도착 — 잠그고 같은 키·같은 본문으로 다시 보낸다');
  it.todo('결과를 모르는 검수 — 다시 읽지 않고 같은 본문으로 다시 보낸다');
  it.todo('서버 거절 — 상세를 다시 읽어 그 단계로');
});
