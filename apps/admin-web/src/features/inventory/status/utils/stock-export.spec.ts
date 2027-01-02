import * as XLSX from 'xlsx';
import type {
  StockSummaryByGroupQuery,
  StockSummaryByGroupResponseDto,
} from '@/lib/types/dto/inventory';
import { group, sku, stockPage } from './__fixtures__/stock';
import {
  buildStockWorkbook,
  fetchAllStockGroups,
  stockSheetRows,
} from './stock-export';

const skuAt = (n: number) => sku({ skuId: `sku-${n}`, skuName: `옵션${n}` });
const groupAt = (n: number) =>
  group({ groupId: `g-${n}`, groupName: `상품${n}`, skus: [skuAt(n)] });
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => groupAt(from + i));

function pager(
  pages: StockSummaryByGroupResponseDto[]
): jest.Mock<
  Promise<StockSummaryByGroupResponseDto>,
  [StockSummaryByGroupQuery]
> {
  return jest.fn(async (query: StockSummaryByGroupQuery) => {
    const found = pages[(query.page ?? 1) - 1];

    if (!found) throw new Error('없는 쪽');

    return found;
  });
}

describe('fetchAllStockGroups', () => {
  it('limit=100 으로 끝 쪽까지 읽고 순서대로 합친다', async () => {
    const fetchPage = pager([
      stockPage(range(1, 100), { total: 250 }),
      stockPage(range(101, 200), { total: 250 }),
      stockPage(range(201, 250), { total: 250 }),
    ]);
    const progress: number[] = [];

    const { groups, showCost } = await fetchAllStockGroups(
      { warehouseId: 'w-1', search: '필' },
      fetchPage,
      (percent) => progress.push(percent)
    );

    expect(fetchPage.mock.calls.map(([q]) => [q.page, q.limit])).toEqual([
      [1, 100],
      [2, 100],
      [3, 100],
    ]);
    expect(fetchPage.mock.calls[0][0]).toMatchObject({
      warehouseId: 'w-1',
      search: '필',
    });
    expect(groups.map((g) => g.groupId)).toEqual(
      range(1, 250).map((g) => g.groupId)
    );
    expect(showCost).toBe(false);
    expect(progress).toEqual([33, 67, 100]);
  });

  it('둘째 쪽이 실패하면 reject 한다', async () => {
    const fetchPage = pager([stockPage(range(1, 100), { total: 250 })]);

    await expect(
      fetchAllStockGroups({}, fetchPage, () => undefined)
    ).rejects.toThrow('없는 쪽');
  });

  it('쪽 사이에 같은 옵션이 두 번 나와도 한 줄만 남긴다', async () => {
    const fetchPage = pager([
      stockPage(range(1, 100), { total: 101 }),
      stockPage([groupAt(100), groupAt(101)], { total: 101 }),
    ]);

    const { groups } = await fetchAllStockGroups(
      {},
      fetchPage,
      () => undefined
    );

    expect(groups.map((g) => g.groupId)).toEqual(
      range(1, 101).map((g) => g.groupId)
    );
  });

  it('같은 상품의 옵션이 두 쪽에 걸쳐도 옵션은 한 번씩만 남는다', async () => {
    const a = group({ groupId: 'g-1', skus: [skuAt(1), skuAt(2)] });
    const b = group({ groupId: 'g-1', skus: [skuAt(2), skuAt(3)] });
    const fetchPage = pager([
      stockPage([a, ...range(2, 100)], { total: 101 }),
      stockPage([b, groupAt(101)], { total: 101 }),
    ]);

    const { groups } = await fetchAllStockGroups(
      {},
      fetchPage,
      () => undefined
    );
    const ids = groups.flatMap((g) => g.skus.map((s) => s.skuId));

    expect(ids.filter((id) => id === 'sku-2')).toHaveLength(1);
    expect(ids).toContain('sku-3');
  });

  it('받는 동안 상품 하나가 앞쪽으로 밀려 빠지면 reject 한다', async () => {
    const fetchPage = pager([
      stockPage(range(1, 100), { total: 101 }),
      stockPage([groupAt(100)], { total: 101 }),
    ]);

    await expect(
      fetchAllStockGroups({}, fetchPage, () => undefined)
    ).rejects.toThrow('받는 동안 목록이 바뀌었어요. 다시 받아 주세요');
  });

  it('쪽마다 total 이 달라지면 reject 한다', async () => {
    const fetchPage = pager([
      stockPage(range(1, 100), { total: 150 }),
      stockPage(range(101, 149), { total: 149 }),
    ]);

    await expect(
      fetchAllStockGroups({}, fetchPage, () => undefined)
    ).rejects.toThrow('받는 동안 목록이 바뀌었어요');
  });

  it('원가는 모든 쪽이 totalCostAmount 를 줄 때만 넣는다', async () => {
    const all = pager([
      stockPage(range(1, 100), { total: 101, totalCostAmount: 10 }),
      stockPage([groupAt(101)], { total: 101, totalCostAmount: 20 }),
    ]);
    const mixed = pager([
      stockPage(range(1, 100), { total: 101, totalCostAmount: 10 }),
      stockPage([groupAt(101)], { total: 101 }),
    ]);

    await expect(
      fetchAllStockGroups({}, all, () => undefined)
    ).resolves.toMatchObject({ showCost: true });
    await expect(
      fetchAllStockGroups({}, mixed, () => undefined)
    ).resolves.toMatchObject({ showCost: false });
  });

  it('결과가 0건이면 빈 목록을 돌려준다', async () => {
    const fetchPage = pager([stockPage([], { total: 0 })]);

    await expect(
      fetchAllStockGroups({}, fetchPage, () => undefined)
    ).resolves.toEqual({ groups: [], showCost: false });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('멈추라고 하면 다음 쪽을 부르지 않고 reject 한다', async () => {
    const fetchPage = pager([
      stockPage(range(1, 100), { total: 250 }),
      stockPage(range(101, 200), { total: 250 }),
    ]);
    let stop = false;

    await expect(
      fetchAllStockGroups(
        {},
        fetchPage,
        () => {
          stop = true;
        },
        () => stop
      )
    ).rejects.toThrow();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe('stockSheetRows', () => {
  const full = sku({
    skuId: 's',
    skuName: '옵션A',
    skuCode: '0012',
    barcodes: ['0880123', '0990456'],
    shelfPosition: 'A-1',
    onHandQuantity: 7,
    unshippedQuantity: 3,
    shortageQuantity: 2,
    safetyStock: 5,
    unitPrice: 1000,
    unitCost: 400,
    incomingDate: '2026-12-25',
    incomingQuantity: 9,
  });
  const g = group({
    groupCode: 'PN00389',
    groupName: '상품A',
    supplierName: '공급처 A',
    skus: [full],
  });

  it('칸 이름과 순서가 스펙과 같다', () => {
    const [row] = stockSheetRows([{ group: g, sku: full }], true);

    expect(Object.keys(row)).toEqual([
      '상품코드',
      '상품명',
      '옵션코드',
      '옵션명',
      '바코드',
      '공급처',
      '등록일자',
      '창고',
      '위치',
      '재고',
      '미발송',
      '부족',
      '안정재고',
      '판매단가',
      '원가',
      '재고금액',
      '입고예정일',
      '입고예정수량',
    ]);
    expect(row).toMatchObject({
      상품코드: 'PN00389',
      옵션코드: '0012',
      바코드: '0880123, 0990456',
      재고: 7,
      원가: 400,
      재고금액: 2800,
      입고예정일: '2026-12-25',
      입고예정수량: 9,
      등록일자: '2026-03-12',
    });
  });

  it('원가를 못 보면 원가·재고금액 키가 없다', () => {
    const [row] = stockSheetRows([{ group: g, sku: full }], false);

    expect(row).not.toHaveProperty('원가');
    expect(row).not.toHaveProperty('재고금액');
    expect(row).toHaveProperty('판매단가', 1000);
  });

  it('없는 값은 null 이다', () => {
    const empty = sku({ shelfPosition: null, incomingDate: null });
    const [row] = stockSheetRows(
      [{ group: group({ groupCode: null, supplierName: null }), sku: empty }],
      true
    );

    expect(row).toMatchObject({
      상품코드: null,
      공급처: null,
      위치: null,
      안정재고: null,
      판매단가: null,
      원가: null,
      재고금액: null,
      입고예정일: null,
    });
  });
});

describe('buildStockWorkbook', () => {
  it('글자 셀과 숫자 셀의 형을 다시 읽어도 지킨다', () => {
    const names = ['=1+1', '+1', '-1', '@SUM(1)'];
    const targets = names.map((name, i) => {
      const s = sku({
        skuId: `s${i}`,
        skuName: name,
        skuCode: '0012',
        barcodes: ['0880123'],
        onHandQuantity: 5,
        unitPrice: 1000,
        unitCost: 100,
      });

      return { group: group({ groupName: name, skus: [s] }), sku: s };
    });

    const book = buildStockWorkbook(stockSheetRows(targets, true));
    const written = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    const sheet = XLSX.read(written, { type: 'buffer' }).Sheets['재고현황'];
    const header = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 })[0];
    const col = (name: string) => header.indexOf(name);
    const cell = (row: number, name: string) =>
      sheet[XLSX.utils.encode_cell({ r: row, c: col(name) })];

    names.forEach((name, i) => {
      expect(cell(i + 1, '상품명')).toMatchObject({ t: 's', v: name });
      expect(cell(i + 1, '상품명').f).toBeUndefined();
    });
    expect(cell(1, '바코드')).toMatchObject({ t: 's', v: '0880123' });
    expect(cell(1, '옵션코드')).toMatchObject({ t: 's', v: '0012' });
    expect(cell(1, '재고')).toMatchObject({ t: 'n', v: 5 });
    expect(cell(1, '재고금액')).toMatchObject({ t: 'n', v: 500 });
  });
});
