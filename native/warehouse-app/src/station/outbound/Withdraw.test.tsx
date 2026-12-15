import 'fake-indexeddb/auto';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createOperationStore } from '../../core/operations/operationStore';
import type { FakeBox } from './__fixtures__/outboundServer';
import {
  BOX1,
  BOX2,
  flash,
  openBox,
  press,
  scan,
  setupInspection,
} from './__fixtures__/renderStation';

const HAIRCLIP_REMOVAL = {
  shipmentLineId: 'l-2',
  skuId: 'sku-2',
  skuCode: 'sku-2',
  skuName: '헤어클립 집게핀',
  sourceLocationId: 'loc-B-11-1',
  locationCode: 'B-11-1',
  boxQty: 2,
  cartQty: 0,
};
const WITHDRAWING: FakeBox = {
  ...BOX1,
  labelState: 'withdrawing',
  removals: [HAIRCLIP_REMOVAL],
};
const SLOW = { timeout: 4000 };
const list = () => screen.getByRole('list', { name: '뺄 상품' });
const recent = () => screen.getByRole('list', { name: '최근 스캔' });
const batchReads = (server: { requests: Array<{ path: string }> }) =>
  server.requests.filter((r) =>
    /^\/outbound-batches\/[^/]+\/work-items$/.test(r.path)
  ).length;

describe('뺄 상품(스펙 §6.2 withdrawing)', () => {
  it('빼는 중인 상자 송장이면 뺄 목록 — 상품을 찍으면 바구니로, 다 빼면 «빠진 상자»', async () => {
    const { server } = await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    expect(
      await screen.findByText('뺄 상품을 찍어 주세요')
    ).toBeInTheDocument();
    expect(
      within(list()).getByText('[B-11-1] 헤어클립 집게핀')
    ).toBeInTheDocument();
    expect(within(list()).getByText('2')).toBeInTheDocument();
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    // 최근 목록은 바코드 숫자가 아니라 서버가 알려 준 뺀 상품 이름(removedSkuName)
    expect(within(recent()).getByText('헤어클립 집게핀')).toBeInTheDocument();
    expect(within(recent()).queryByText('8801002')).toBeNull();
    const before = batchReads(server);
    scan('8801002');
    expect(await screen.findByText('빠진 상자')).toBeInTheDocument();
    expect(flash()).toBe('complete');
    expect(server.box('421033881907')?.withdrawn).toBe(true);
    // 박스가 빠지면 상태바 배치 분모가 바로 줄도록 배치 항목을 다시 읽는다
    await waitFor(() => expect(batchReads(server)).toBeGreaterThan(before));
  });

  it('꺼낸 상품은 최근 목록에 «되돌림»으로 적는다 — 검수의 «+1» 과 헷갈리지 않게', async () => {
    await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    const row = (await within(recent()).findByText('헤어클립 집게핀')).closest(
      'li'
    );
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('되돌림')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('−1')).toBeInTheDocument();
    expect(within(row as HTMLElement).queryByText('+1')).toBeNull();
  });

  it('꺼낸 뒤 기기 저장이 실패해 같은 스캔을 다시 보내도 «되돌림»은 한 줄만 남는다', async () => {
    const box: FakeBox = {
      ...WITHDRAWING,
      removals: [{ ...HAIRCLIP_REMOVAL, boxQty: 3 }],
    };
    const { server, runtime } = await setupInspection({ boxes: [box] });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    const original = runtime.store.draft.bind(runtime.store);
    let failClear = true;
    vi.spyOn(runtime.store, 'draft').mockImplementation(async (id, update) => {
      if (id.includes(':scan:') && update && failClear) {
        const before = await original(id);
        const after = update(before as never) as unknown[] | undefined;
        if (
          Array.isArray(before) &&
          Array.isArray(after) &&
          after.length < before.length
        ) {
          failClear = false;
          throw new Error('disk full');
        }
      }
      return original(id, update as never);
    });
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('2')).toBeInTheDocument()
    );
    const retryButton = await screen.findByRole('button', {
      name: '처리 내역 확인',
    });
    await act(async () => retryButton.click());
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '처리 내역 확인' })
      ).toBeNull()
    );
    expect(within(recent()).getAllByText('헤어클립 집게핀')).toHaveLength(1);
    // 다시 보낸 요청은 같은 키 — 서버는 저장된 결과를 돌려준다(이 가짜 서버는 키를 거르지 않는다)
    const keys = server.requests
      .filter((r) => r.path.endsWith('/return-bin-removals'))
      .map((r) => r.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('응답에 뺀 상품 이름이 없으면(옛 core) 바코드를 적는다', async () => {
    await setupInspection({
      boxes: [{ ...WITHDRAWING, omitRemovedName: true }],
    });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    await waitFor(() =>
      expect(within(recent()).getByText('8801002')).toBeInTheDocument()
    );
  });

  it('바구니 설정 없이 상품을 받는다', async () => {
    const { server } = await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    expect(
      screen.queryByRole('link', { name: '설정 열기' })
    ).not.toBeInTheDocument();

    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    expect(
      server.requests.find((r) => r.path.endsWith('/return-bin-removals'))?.body
    ).toEqual({
      barcode: '8801002',
      quantity: 1,
    });
  });

  it('바구니 바코드를 찍으면 «뺄 상품을 찍어 주세요»', async () => {
    await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('RB-01');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '바구니 바코드예요'
    );
  });

  it('F11 로 뺀 상자는 그 자리에서 뺄 상품으로 이어 간다', async () => {
    const { server } = await setupInspection({});
    await openBox('421033881907');
    scan('8801002');
    await waitFor(() => expect(server.scans).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /상자 빼기/ })
      ).toBeInTheDocument()
    );
    press('F11');
    press('F11');
    // F11 두 번 → 빼기 → 송장 재조회 → 뺄 상품, 다시 빼기 → 빠진 박스까지 왕복이 길다. CI 부하에서 기본 1초를 넘긴다
    await screen.findByText('뺄 상품을 찍어 주세요', undefined, SLOW);
    // 다시 그린 화면이 송장 줄을 한 번 더 남기지 않는다(처음 찍었을 때 한 줄뿐)
    expect(within(recent()).getAllByText('4210-3388-1907')).toHaveLength(1);
    await waitFor(() =>
      expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
    );
    scan('8801002');
    expect(
      await screen.findByText('빠진 상자', undefined, SLOW)
    ).toBeInTheDocument();
  });

  it('검수 중에 상자가 배치에서 빠졌으면 상품을 찍는 순간 뺄 상품으로 넘어가고 이유를 알린다', async () => {
    const { server } = await setupInspection({});
    await openBox('421033881907');
    scan('8801002');
    await waitFor(() => expect(server.scans).toHaveLength(1));
    const box = server.box('421033881907');
    if (!box) throw new Error('Missing box');
    box.labelState = 'withdrawing';
    box.removals = WITHDRAWING.removals ?? [];
    await waitFor(() =>
      expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
    );
    scan('8801002');
    expect(
      await screen.findByRole('list', { name: '뺄 상품' }, SLOW)
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/방금 찍은 상품은 담지 말고/)
    ).toBeInTheDocument();
    expect(server.scans).toHaveLength(1);
  });

  it('다른 사람이 먼저 뺀 상품을 찍으면 그렇다고 알리고 남은 줄로 고친다', async () => {
    const color = {
      ...HAIRCLIP_REMOVAL,
      shipmentLineId: 'l-1',
      skuId: 'sku-1',
      skuCode: 'sku-1',
      skuName: '컬러크림 6N',
      sourceLocationId: 'loc-A-03-2',
      locationCode: 'A-03-2',
      boxQty: 1,
    };
    const { server } = await setupInspection({
      boxes: [{ ...WITHDRAWING, removals: [HAIRCLIP_REMOVAL, color] }],
    });
    await openBox('421033881907');
    await within(list()).findByText('[B-11-1] 헤어클립 집게핀');
    server.box('421033881907')!.removals = [{ ...color }];

    scan('8801002');

    expect(
      await screen.findByText('다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.')
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(list()).queryByText('[B-11-1] 헤어클립 집게핀')).toBeNull()
    );
    expect(
      within(list()).getByText('[A-03-2] 컬러크림 6N')
    ).toBeInTheDocument();
  });

  it('남이 뺀 상품을 SKU 바코드로 찍어도 남이 뺐다고 알린다', async () => {
    const color = {
      ...HAIRCLIP_REMOVAL,
      shipmentLineId: 'l-1',
      skuId: 'sku-1',
      skuCode: 'sku-1',
      skuName: '컬러크림 6N',
      sourceLocationId: 'loc-A-03-2',
      locationCode: 'A-03-2',
      boxQty: 1,
    };
    const { server } = await setupInspection({
      boxes: [{ ...WITHDRAWING, removals: [HAIRCLIP_REMOVAL, color] }],
    });
    await openBox('421033881907');
    await within(list()).findByText('[B-11-1] 헤어클립 집게핀');
    server.box('421033881907')!.removals = [{ ...color }];

    scan('SKU-sku-2');

    expect(
      await screen.findByText('다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.')
    ).toBeInTheDocument();
  });

  it('다른 사람이 상자를 다 뺐으면 찍은 상품을 바구니에 넣지 말라고 알린다', async () => {
    const { server } = await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await within(list()).findByText('[B-11-1] 헤어클립 집게핀');
    const box = server.box('421033881907')!;
    box.withdrawn = true;
    box.removals = [];

    scan('8801002');

    expect(
      await screen.findByText(
        '다른 사람이 이 상자를 이미 다 뺐어요. 이 상품은 바구니에 넣지 마세요.'
      )
    ).toBeInTheDocument();
  });

  it('다른 사람이 다른 상품을 뺀 사이 이 상자에 없는 상품을 찍으면 원래 안내', async () => {
    const color = {
      ...HAIRCLIP_REMOVAL,
      shipmentLineId: 'l-1',
      skuId: 'sku-1',
      skuCode: 'sku-1',
      skuName: '컬러크림 6N',
      sourceLocationId: 'loc-A-03-2',
      locationCode: 'A-03-2',
      boxQty: 1,
    };
    const { server } = await setupInspection({
      boxes: [{ ...WITHDRAWING, removals: [HAIRCLIP_REMOVAL, color] }, BOX2],
    });
    await openBox('421033881907');
    await within(list()).findByText('[B-11-1] 헤어클립 집게핀');
    server.box('421033881907')!.removals = [{ ...color }];

    scan('8801003');

    expect(
      await screen.findByText('이 상품은 이 상자에서 뺄 게 없어요.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/다른 사람이/)).toBeNull();
  });

  it('이 상자에 없는 상품을 찍으면 원래 안내를 그대로 보인다', async () => {
    await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await within(list()).findByText('[B-11-1] 헤어클립 집게핀');

    scan('8801001');

    expect(
      await screen.findByText('이 상품은 이 상자에서 뺄 게 없어요.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/다른 사람이/)).toBeNull();
  });

  it('Esc 는 뺄 상품을 내려놓는다', async () => {
    await setupInspection({ boxes: [WITHDRAWING] });
    // 스캔 큐가 준비되고 Esc 가 등록될 때까지 — 준비 전 내려놓기는 «확인 못 한 스캔» 거절이 맞다
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    press('Escape');
    expect(await screen.findByText('송장을 찍어 주세요')).toBeInTheDocument();
  });

  it('빠진 상자 화면에서 다른 송장은 새 상자로 열고, 상품은 앞 스캔 확인 중이라고 하지 않는다', async () => {
    const { server } = await setupInspection({ boxes: [WITHDRAWING, BOX2] });
    await openBox('421033881907');
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    scan('8801002');
    await screen.findByText('빠진 상자');
    scan('8801002');
    await waitFor(() => expect(flash()).toBe('error'));
    expect(
      screen.queryByText(
        '앞 스캔을 확인하고 있어요. 확인이 끝난 뒤 다시 찍어 주세요.'
      )
    ).toBeNull();
    expect(
      await screen.findByText('이미 다 뺀 상자예요. 다음 송장을 찍어 주세요.')
    ).toBeInTheDocument();
    expect(screen.getByText('빠진 상자')).toBeInTheDocument();
    scan('421033881915');
    await waitFor(() =>
      expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
    );
    expect(screen.queryByText('빠진 상자')).toBeNull();
    expect(
      server.requests.some(
        (r) =>
          r.path.endsWith('/return-bin-removals') &&
          r.path.includes('421033881915')
      )
    ).toBe(false);
  });

  it('스캔 큐가 준비되기 전에 찍은 상품은 받지 않고 이유를 보인다', async () => {
    // 이 박스의 저장된 스캔 읽기를 붙잡는다 — 복구가 끝나기 전(큐 준비 전)을 시간에 맡기지 않고 만든다
    const store = createOperationStore(crypto.randomUUID());
    const draft = store.draft;
    let releaseRestore!: () => void;
    const restoreHeld = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    vi.spyOn(store, 'draft').mockImplementation(async (id, update) => {
      if (!update && id.includes(':scan:withdraw:')) await restoreHeld;
      return draft(id, update);
    });
    const { server } = await setupInspection({ boxes: [WITHDRAWING], store });
    scan('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    expect(document.querySelector('[data-intake="blocked"]')).not.toBeNull();
    scan('8801002');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '앞 스캔을 확인하고 있어요'
    );
    expect(flash()).toBe('error');
    expect(
      server.requests.some((r) => r.path.endsWith('/return-bin-removals'))
    ).toBe(false);
    // 복구가 끝나면 받는다
    await act(async () => releaseRestore());
    await waitFor(() =>
      expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
    );
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    expect(
      server.requests.filter((r) => r.path.endsWith('/return-bin-removals'))
    ).toHaveLength(1);
  });
});

describe('빠진 상자 뒤 다음 할 일', () => {
  const bar = () => within(screen.getByRole('toolbar', { name: '기능키' }));
  const next = async () =>
    within(await screen.findByRole('region', { name: '다음 할 일' }));

  async function drain() {
    const setup = await setupInspection({ boxes: [WITHDRAWING] });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    scan('8801002');
    await screen.findByText('빠진 상자');
    return setup;
  }

  it('바구니에 든 상품과 원래 위치, 주문이 어디로 가는지 보여 주고 F4 로 되돌림 적치를 연다', async () => {
    const { router } = await drain();
    expect(
      within(
        await (await next()).findByRole('list', { name: '되돌릴 상품' })
      ).getByRole('listitem')
    ).toHaveTextContent('헤어클립 집게핀 2개 → B-11-1');
    expect(
      (await next()).getByText(/관리자가 «출고 준비»에서 다시 준비해요/)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        bar().getByRole('button', { name: /되돌림 적치/ })
      ).toBeInTheDocument()
    );
    press('F4');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/returns/putaway')
    );
  });

  it('바구니가 비어 있으면 그렇게 알리고 F4 는 원래 탭 이동으로 둔다', async () => {
    const { server, router } = await setupInspection({ boxes: [WITHDRAWING] });
    const box = server.box('421033881907');
    if (!box) throw new Error('Missing box');
    box.removals = [];
    box.withdrawn = true;
    scan('421033881907');
    await screen.findByText('빠진 상자');
    expect(
      await (await next()).findByText('되돌림 바구니는 비어 있어요.')
    ).toBeInTheDocument();
    expect(bar().queryByRole('button', { name: /되돌림 적치/ })).toBeNull();
    press('F4');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/putaway')
    );
  });

  it('취소되어 빠진 상자는 주문 전체 취소로 단정하지 않는다', async () => {
    const setup = await setupInspection({
      boxes: [{ ...WITHDRAWING, canceling: true }],
    });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    scan('8801002');
    expect(
      await (await next()).findByText(/이 상자는 취소되어 다시 보내지 않아요/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/주문 전체 취소·환불과 다른 상자의 출고 상태는/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/다시 준비해요/)).toBeNull();
    expect(setup.server.box('421033881907')?.withdrawn).toBe(true);
  });

  it('다른 상자가 빠지면 앞 상자 때 읽은 바구니로 판단하지 않고 새로 읽을 때까지 기다린다', async () => {
    const { server } = await setupInspection({
      boxes: [
        WITHDRAWING,
        { ...BOX2, labelState: 'withdrawing', removals: [] },
      ],
    });
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    scan('8801002');
    expect(
      within(
        await (await next()).findByRole('list', { name: '되돌릴 상품' })
      ).getByRole('listitem')
    ).toHaveTextContent('헤어클립 집게핀 2개 → B-11-1');
    // 그 사이 바구니를 비웠고(되돌림 적치), 다음 상자의 조회는 아직 오지 않았다
    server.returnBin.splice(0);
    const release = server.holdReturnBin();
    const other = server.box('421033881915');
    if (!other) throw new Error('Missing box');
    other.withdrawn = true;
    scan('421033881915');
    await screen.findByRole('heading', { name: '4210-3388-1915' });
    expect(
      await (await next()).findByText('되돌림 바구니를 확인하고 있어요.')
    ).toBeInTheDocument();
    expect(
      (await next()).queryByRole('list', { name: '되돌릴 상품' })
    ).toBeNull();
    expect(bar().queryByRole('button', { name: /되돌림 적치/ })).toBeNull();
    await act(async () => release());
    expect(
      await (await next()).findByText('되돌림 바구니는 비어 있어요.')
    ).toBeInTheDocument();
  });

  it('바구니를 확인하지 못하면 되돌림 적치에서 확인하라고 하고 F4 로 열 수 있게 둔다', async () => {
    const { server, router } = await setupInspection({ boxes: [WITHDRAWING] });
    server.config.returnBinFail = true;
    await openBox('421033881907');
    await screen.findByText('뺄 상품을 찍어 주세요');
    scan('8801002');
    await waitFor(() =>
      expect(within(list()).getByText('1')).toBeInTheDocument()
    );
    scan('8801002');
    expect(
      await (await next()).findByText(/되돌림 바구니를 확인하지 못했어요/)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        bar().getByRole('button', { name: /되돌림 적치/ })
      ).toBeInTheDocument()
    );
    press('F4');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/returns/putaway')
    );
  });
});
