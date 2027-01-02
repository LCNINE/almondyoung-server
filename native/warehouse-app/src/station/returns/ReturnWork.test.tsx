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
import type {
  ArrivalBody,
  FakeReturn,
  InspectionBody,
  ReturnsServer,
} from './__fixtures__/returnsServer';

vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));

const SUCCESS_HZ = 1760;
const COMPLETE_HZ = 2093;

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
      'bg-[#f4f4f5]',
      'font-bold',
      'text-[#18181b]'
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

const BIG: FakeReturn = {
  id: 'cr-6',
  orderNo: 'O-1006',
  customerName: '최유나',
  status: 'arrived',
  requestedAt: '2026-10-23T01:00:00.000Z',
  lines: [
    {
      id: 'crl-6a',
      productName: '헤어밴드',
      items: [
        {
          id: 'cri-6a',
          skuName: '헤어밴드',
          expectedQty: 12,
          arrivedQty: 10,
          barcodes: ['8806001'],
        },
      ],
    },
  ],
};

describe('Task 3 리뷰 — 입력', () => {
  it('이미 도착이 두 자리여도 숫자로 누계를 친다', async () => {
    setupReturns({ returns: [BIG] });
    await openReturn('O-1006');

    await typeHuman(['1', '2']);

    expect(countOf('cri-6a')).toBe('12 / 12');
  });

  it('스캔 뒤 첫 숫자는 그 줄을 덮어쓴다', async () => {
    setupReturns({ returns: [BIG] });
    await openReturn('O-1006');
    scan('8806001');
    await waitFor(() => expect(countOf('cri-6a')).toBe('11 / 12'));

    await typeHuman(['1', '0']);

    expect(countOf('cri-6a')).toBe('10 / 12');
  });

  it('보류로 바꾼 뒤 같은 수를 쳐도 되돌리기와 나가기 확인이 남는다', async () => {
    setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    press('F8');
    await typeHuman(['2']);

    await typeHuman(['2']);

    expect(
      within(side()).getByRole('button', { name: '양품으로 되돌리기' })
    ).toBeInTheDocument();

    press('Escape');

    expect(
      await screen.findByText('한 번 더 누르면 찍은 것을 버려요')
    ).toBeInTheDocument();
  });

  it('고르기 중 스캔과 숫자 명령이 한 번에 와도 표시는 새 상품 기준이다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));
    press('F8');
    await screen.findByText('불량인지 보류인지 고르세요');

    act(() => {
      for (const key of [...'8805002', 'Enter'])
        window.dispatchEvent(new KeyboardEvent('keydown', { key }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }));
    });

    await waitFor(() => expect(countOf('cri-5b')).toBe('1 / 1'));
    expect(marksOf('cri-5a')).toBe('8805001 · 양품 1 · 불량 0');
    expect(itemRow('cri-5b')).toHaveAttribute('aria-current', 'true');
  });

  it('없는 상품 안내는 줄을 바꾸면 걷힌다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('9999');
    await screen.findByRole('alert');

    await typeHuman(['ArrowDown']);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('줄은 버튼이라 키보드로 고를 수 있다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    fireEvent.click(
      within(itemRow('cri-5b')).getByRole('button', { name: /브라운 크림/ })
    );

    expect(itemRow('cri-5b')).toHaveAttribute('aria-current', 'true');
  });

  it('미도착으로 닫힌 반품에서 숨긴 상품을 찍어도 고른 줄이 남는다', async () => {
    setupReturns({ returns: [{ ...PARTIAL, missingClosed: true }] });
    await openReturn('O-1002');

    scan('8801003');
    await act(async () => {});

    expect(itemRow('cri-2')).toHaveAttribute('aria-current', 'true');
    expect(within(side()).getByText('헤어클립 집게핀')).toBeInTheDocument();
  });

  it('고르기 중에는 되돌리기를 기능키 바에 남기고, 오른쪽 바꾸기 버튼에 F8 을 적는다', async () => {
    setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('1 / 2'));

    expect(
      within(side()).getByRole('button', { name: /불량으로 바꾸기\s*F8/ })
    ).toBeInTheDocument();

    press('F8');
    await screen.findByText('불량인지 보류인지 고르세요');

    await waitFor(() =>
      expect(
        bar().getByRole('button', { name: /F9\s*방금 찍은 것 되돌리기/ })
      ).toBeInTheDocument()
    );
  });
});

describe('브랜치 리뷰', () => {
  it('보류 뒤 숫자로 수량을 줄여도 남은 보류를 양품으로 되돌릴 수 있다', async () => {
    setupReturns({ returns: [BIG] });
    await openReturn('O-1006');
    await typeHuman(['1', '2']);
    press('F8');
    await typeHuman(['2']);
    await typeHuman(['1', '1']);

    expect(countOf('cri-6a')).toBe('11 / 12');
    fireEvent.click(
      within(side()).getByRole('button', { name: '양품으로 되돌리기' })
    );

    expect(marksOf('cri-6a')).toBe('8806001 · 양품 11 · 불량 0');
  });

  it('미도착으로 닫힌 반품을 숨긴 상품으로 찍어 열어도 보이는 줄을 고른다', async () => {
    setupReturns({ returns: [{ ...PARTIAL, missingClosed: true }] });
    await openByScan('8801003');

    expect(itemRow('cri-2')).toHaveAttribute('aria-current', 'true');
    expect(within(side()).getByText('헤어클립 집게핀')).toBeInTheDocument();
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
      within(side()).getByRole('button', { name: /불량으로 바꾸기/ })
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

const arrivalPosts = (server: ReturnsServer) =>
  server.requests
    .filter((r) => r.method === 'POST' && r.path.endsWith('/arrivals'))
    .map((r) => r.body as ArrivalBody);
const inspectionPosts = (server: ReturnsServer) =>
  server.requests
    .filter((r) => r.method === 'POST' && r.path.endsWith('/inspection'))
    .map((r) => r.body as InspectionBody);

async function scanAll(codes: string[], last: [string, string]) {
  for (const code of codes) scan(code);
  await waitFor(() => expect(countOf(last[0])).toBe(last[1]));
}

describe('검수 끝내기', () => {
  it('두 번 눌러 도착에 검수를 실어 보내고 목록에 결과 한 줄', async () => {
    const { server, beeps } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001', '8805001', '8805002'], ['cri-5b', '1 / 1']);
    press('F8');
    await typeHuman(['1']);

    press('F10');

    expect(
      await screen.findByText('한 번 더 누르면 환불을 요청해요')
    ).toBeInTheDocument();
    expect(arrivalPosts(server)).toHaveLength(0);

    press('F10');

    expect(
      await screen.findByText(
        'O-1005 검수까지 끝냈어요 — 환불을 요청했어요. 양품 2개는 F4 적치에서 선반에 넣어 주세요.'
      )
    ).toBeInTheDocument();
    expect(arrivalPosts(server)).toHaveLength(1);
    expect(arrivalPosts(server)[0].items).toEqual([
      { customerReturnItemId: 'cri-5a', quantity: 2, knownArrivedQty: 0 },
      { customerReturnItemId: 'cri-5b', quantity: 1, knownArrivedQty: 0 },
    ]);
    expect(arrivalPosts(server)[0].inspection).toEqual([
      { customerReturnItemId: 'cri-5a', accepted: 2, rejected: 0, held: 0 },
      { customerReturnItemId: 'cri-5b', accepted: 0, rejected: 1, held: 0 },
    ]);
    expect(inspectionPosts(server)).toHaveLength(0);
    expect(beeps.at(-1)?.frequency).toBe(COMPLETE_HZ);
  });

  it('이미 다 도착한 반품은 검수만 보낸다', async () => {
    const { server } = setupReturns({ returns: [READY] });
    await openReturn('O-1003');

    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');

    expect(
      await screen.findByText(/O-1003 검수까지 끝냈어요/)
    ).toBeInTheDocument();
    expect(arrivalPosts(server)).toHaveLength(0);
    expect(inspectionPosts(server)).toHaveLength(1);
  });

  it('보류가 있으면 CS 확인으로 넘겨요', async () => {
    setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    press('F8');
    await typeHuman(['2']);

    press('F10');
    expect(
      await screen.findByText('한 번 더 누르면 CS 확인으로 넘겨요')
    ).toBeInTheDocument();
    press('F10');

    expect(
      await screen.findByText(
        'O-1003 검수까지 끝냈어요 — CS 확인으로 넘겼어요. 양품 1개는 F4 적치에서 선반에 넣어 주세요.'
      )
    ).toBeInTheDocument();
  });

  it('교환이면 교환품 출고를 지시해요', async () => {
    setupReturns({ returns: [{ ...READY, kind: 'exchange' }] });
    await openReturn('O-1003');

    press('F10');

    expect(
      await screen.findByText('한 번 더 누르면 교환품 출고를 지시해요')
    ).toBeInTheDocument();
  });

  it('첫 누름 뒤 찍으면 누름이 풀린다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001', '8805001', '8805002'], ['cri-5b', '1 / 1']);
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');

    fireEvent.click(itemRow('cri-5a'));
    press('F10');

    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    expect(arrivalPosts(server)).toHaveLength(0);
  });

  it('두 번째 F10 이 렌더 전에 두 번 와도 한 번만 보낸다', async () => {
    const { server } = setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');

    act(() => {
      fireEvent.keyDown(window, { key: 'F10' });
      fireEvent.keyDown(window, { key: 'F10' });
    });

    await screen.findByText(/O-1003 검수까지 끝냈어요/);
    expect(inspectionPosts(server)).toHaveLength(1);
  });

  it('보내는 중엔 스캔·입력이 오류음이고 수 그대로', async () => {
    const { server } = setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    const release = server.holdWrites();
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');
    await act(async () => {});

    scan('8801004');
    await waitFor(() => expect(flash()).toBe('error'));
    expect(countOf('cri-4')).toBe('2 / 2');

    release();
    await screen.findByText(/O-1003 검수까지 끝냈어요/);
  });
});

describe('덜 왔어요', () => {
  it('찍은 수만 도착으로 보내고 목록에 남은 물건은 CS 가 정해요', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);

    press('F11');

    expect(
      await screen.findByText('남은 물건은 CS 가 정해요')
    ).toBeInTheDocument();
    expect(arrivalPosts(server)).toHaveLength(1);
    expect(arrivalPosts(server)[0].items).toEqual([
      { customerReturnItemId: 'cri-5a', quantity: 1, knownArrivedQty: 0 },
    ]);
    expect(inspectionPosts(server)).toHaveLength(0);
  });

  it('찍은 게 없으면 누를 수 없다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');

    press('F11');
    await act(async () => {});

    expect(arrivalPosts(server)).toHaveLength(0);
    expect(region()).toBeInTheDocument();
  });

  it('불량·보류를 고른 뒤면 두 번 눌러야 하고 표시는 보내지 않는다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    press('F8');
    await typeHuman(['1']);

    press('F11');

    expect(
      await screen.findByText(
        '불량·보류 표시는 남은 물건이 정해진 뒤 다시 골라요'
      )
    ).toBeInTheDocument();
    expect(arrivalPosts(server)).toHaveLength(0);

    press('F11');

    expect(
      await screen.findByText('남은 물건은 CS 가 정해요')
    ).toBeInTheDocument();
    expect(inspectionPosts(server)).toHaveLength(0);
  });

  it('이미 도착한 반품이면 두 번 눌러야 보낸다', async () => {
    const { server } = setupReturns({ returns: [PARTIAL] });
    await openReturn('O-1002');
    await scanAll(['8801002'], ['cri-2', '2 / 3']);

    press('F11');
    await screen.findByText('한 번 더 누르면 새로 찍은 것만 도착으로 보내요');
    expect(arrivalPosts(server)).toHaveLength(0);

    press('F11');

    expect(
      await screen.findByText('남은 물건은 CS 가 정해요')
    ).toBeInTheDocument();
    expect(arrivalPosts(server)[0].items).toEqual([
      { customerReturnItemId: 'cri-2', quantity: 1, knownArrivedQty: 1 },
    ]);
  });
});

describe('보내는 중 탭을 나갔다 돌아오면', () => {
  it('다시 연 화면이 진행 중인 도착의 키를 이어 써 같은 소포가 두 번 도착하지 않는다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    const release = server.holdWrites();
    press('F11');
    await act(async () => {});

    press('F2');
    await screen.findByText('page /outbound/batches');
    press('F7');
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    press('F11');
    await act(async () => {});
    release();

    await waitFor(() => expect(arrivalPosts(server)).toHaveLength(2));
    await act(async () => {});
    const posts = arrivalPosts(server);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
    expect(server.view('cr-5').lines[0].items[0].arrivedQty).toBe(1);
  });
});

describe('결과를 모르는 쓰기', () => {
  it('도착을 모르면 잠그고 F10 이 같은 키·같은 본문으로 다시 보내 검수까지', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001', '8805001', '8805002'], ['cri-5b', '1 / 1']);
    server.failNext({ method: 'POST', applied: true });
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요 — F10 다시 보내기'
    );

    scan('8805001');
    await waitFor(() => expect(flash()).toBe('error'));
    press('F9');
    expect(countOf('cri-5a')).toBe('2 / 2');

    press('F10');

    await screen.findByText(/O-1005 검수까지 끝냈어요/);
    const posts = arrivalPosts(server);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(server.arrivals).toHaveLength(2);
    expect(server.inspections).toHaveLength(1);
    expect(inspectionPosts(server)).toHaveLength(0);
  });

  it('검수를 모르면 다시 읽지 않고 F10 이 같은 검수 본문을 다시 보낸다', async () => {
    const { server } = setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    press('F8');
    await typeHuman(['1']);
    server.failNext({ method: 'POST', status: 503 });
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요 — F10 다시 보내기'
    );
    expect(marksOf('cri-4')).toBe('8801004 · 양품 1 · 불량 1');

    press('F10');

    await screen.findByText(/O-1003 검수까지 끝냈어요/);
    const posts = inspectionPosts(server);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
  });

  it('새 도착 뒤 검수만 503 이면 도착은 한 번, 같은 검수 본문을 다시 보낸다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    server.config.isOldCore = true;
    await openReturn('O-1005');
    await scanAll(['8805001', '8805001', '8805002'], ['cri-5b', '1 / 1']);
    press('F8');
    await typeHuman(['2']);
    server.failNext({ method: 'POST', status: 503, write: 'inspection' });
    press('F10');
    await screen.findByText('한 번 더 누르면 CS 확인으로 넘겨요');
    press('F10');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요 — F10 다시 보내기'
    );
    expect(marksOf('cri-5b')).toBe('8805002 · 양품 0 · 불량 0 · 보류 1');
    expect(
      within(side()).getByRole('button', { name: /다시 보내기/ })
    ).toBeInTheDocument();

    press('F10');

    await screen.findByText(/O-1005 검수까지 끝냈어요 — CS 확인으로 넘겼어요/);
    expect(arrivalPosts(server)).toHaveLength(1);
    const posts = inspectionPosts(server);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
  });

  it('검수가 반영됐는데 응답을 잃어 보류로 넘어갔어도 같은 결과 재전송은 성공', async () => {
    const { server } = setupReturns({ returns: [READY] });
    await openReturn('O-1003');
    press('F8');
    await typeHuman(['2']);
    server.failNext({ method: 'POST', applied: true });
    press('F10');
    await screen.findByText('한 번 더 누르면 CS 확인으로 넘겨요');
    press('F10');
    await screen.findByText('결과를 확인하지 못했어요 — F10 다시 보내기');

    press('F10');

    await screen.findByText(/O-1003 검수까지 끝냈어요/);
    expect(server.inspections).toHaveLength(1);
  });

  it('덜 왔어요의 결과를 모르면 F11 이 도착만 다시 보낸다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    server.failNext({ method: 'POST' });
    press('F11');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요 — F11 다시 보내기'
    );

    press('F11');

    expect(
      await screen.findByText('남은 물건은 CS 가 정해요')
    ).toBeInTheDocument();
    const posts = arrivalPosts(server);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(inspectionPosts(server)).toHaveLength(0);
  });
});

describe('서버 거절 — 상세를 다시 읽는다', () => {
  it('그 사이 취소됐으면 취소된 반품이에요 뒤 목록', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    server.setStatus('cr-5', 'cancelled');

    press('F11');

    expect(await screen.findByText('취소된 반품이에요')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '반품 검수' })).toBeNull()
    );
  });

  it('도착 뒤 검수가 거절되면 다시 읽어 이미 도착한 수로 연다 — 같은 소포를 두 번 보내지 않는다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    server.config.isOldCore = true;
    await openReturn('O-1005');
    await scanAll(['8805001', '8805001', '8805002'], ['cri-5b', '1 / 1']);
    server.failNext({ method: 'POST', status: 400, write: 'inspection' });
    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(countOf('cri-5a')).toBe('2 / 2'));

    press('F10');
    await screen.findByText('한 번 더 누르면 환불을 요청해요');
    press('F10');

    await screen.findByText(/O-1005 검수까지 끝냈어요/);
    expect(arrivalPosts(server)).toHaveLength(1);
  });

  it('그사이 도착 수량이 바뀌어 거절되면 알리고 바뀐 수로 다시 연다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    server.arrive('cr-5', 'cri-5a', 1);

    press('F11');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '다른 작업자가 먼저 변경했어요'
    );
    expect(countOf('cri-5a')).toBe('1 / 2');
    expect(server.arrivals).toHaveLength(0);

    scan('8805001');
    await waitFor(() => expect(countOf('cri-5a')).toBe('2 / 2'));
  });

  it('거절 뒤 다시 읽기도 실패하면 잠근 채 안내만 바꾼다', async () => {
    const { server } = setupReturns({ returns: [TWO] });
    await openReturn('O-1005');
    await scanAll(['8805001'], ['cri-5a', '1 / 2']);
    server.setStatus('cr-5', 'cancelled');
    server.failNext({ method: 'GET' });

    press('F11');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '다시 읽지 못했어요 — 이 반품을 다시 열어 확인하세요'
    );
    expect(region()).toBeInTheDocument();
    scan('8805001');
    await waitFor(() => expect(flash()).toBe('error'));
    expect(countOf('cri-5a')).toBe('1 / 2');
  });
});
