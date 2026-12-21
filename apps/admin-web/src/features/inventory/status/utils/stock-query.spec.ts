import {
  readStockState,
  toStockQuery,
  writeStockState,
  type StockListState,
} from './stock-query';

const WAREHOUSE = '11111111-1111-1111-1111-111111111111';
const SUPPLIER = '22222222-2222-2222-2222-222222222222';

const EMPTY: StockListState = {
  searchBy: 'all',
  searchBy2: 'all',
  queue: [],
  page: 1,
};

const FULL: StockListState = {
  warehouseId: WAREHOUSE,
  supplierId: SUPPLIER,
  search: '펌제',
  searchBy: 'name',
  search2: '8801',
  searchBy2: 'barcode',
  optionSearch: '빨강',
  optionSearch2: '대',
  queue: ['in_stock', 'below_safety_stock'],
  saleStatus: 'on_sale',
  soldOut: 'partial',
  registeredFrom: '2026-01-01',
  registeredTo: '2026-01-31',
  restockFrom: '2026-02-01',
  restockTo: '2026-02-28',
  sort: 'unshipped_desc',
  optionSort: 'barcode_asc',
  page: 3,
};

describe('재고 현황 주소 상태', () => {
  it('모든 값을 채운 상태는 쓰고 읽으면 같다', () => {
    expect(readStockState(writeStockState(FULL))).toEqual(FULL);
  });

  it('빈 값과 기본값은 주소에 쓰지 않는다', () => {
    expect(writeStockState(EMPTY).toString()).toBe('');
    expect(readStockState(new URLSearchParams())).toEqual(EMPTY);
  });

  it('주소의 queue 에서 모르는 값은 버린다', () => {
    const state = readStockState(
      new URLSearchParams('queue=shortage,below_safety_stock')
    );

    expect(state.queue).toEqual(['below_safety_stock']);
    expect(
      readStockState(new URLSearchParams('queue=bogus,in_stock')).queue
    ).toEqual(['in_stock']);
  });

  it('page 가 숫자가 아니거나 1 보다 작으면 1쪽이다', () => {
    expect(readStockState(new URLSearchParams('page=abc')).page).toBe(1);
    expect(readStockState(new URLSearchParams('page=0')).page).toBe(1);
    expect(readStockState(new URLSearchParams('page=2.5')).page).toBe(1);
    expect(readStockState(new URLSearchParams('page=4')).page).toBe(4);
  });

  it('모르는 enum 값은 버린다', () => {
    const state = readStockState(
      new URLSearchParams(
        'sort=nope&optionSort=nope&saleStatus=x&soldOut=x&searchBy=x&searchBy2=y'
      )
    );

    expect(state).toEqual(EMPTY);
  });

  it('잘못된 날짜 꼴과 UUID 가 아닌 창고·공급처는 버린다', () => {
    const state = readStockState(
      new URLSearchParams(
        'registeredFrom=2026-1-1&registeredTo=2026-02-30&restockFrom=abc&restockTo=2026-03-01&warehouseId=x&supplierId=y'
      )
    );

    expect(state.registeredFrom).toBeUndefined();
    expect(state.registeredTo).toBeUndefined();
    expect(state.restockFrom).toBeUndefined();
    expect(state.restockTo).toBe('2026-03-01');
    expect(state.warehouseId).toBeUndefined();
    expect(state.supplierId).toBeUndefined();
  });

  it('검색어 양끝 공백은 지운다', () => {
    const state = readStockState(
      new URLSearchParams({ q: '  펌제  ', q2: '   ', optionSearch: ' 빨강 ' })
    );

    expect(state.search).toBe('펌제');
    expect(state.search2).toBeUndefined();
    expect(state.optionSearch).toBe('빨강');
  });

  it('창고 없는 상태의 쿼리에도 limit 이 들어가고 빈 queue 는 빠진다', () => {
    const query = toStockQuery(EMPTY, 20);

    expect(query.limit).toBe(20);
    expect(query.page).toBe(1);
    expect(query.warehouseId).toBeUndefined();
    expect(query.queue).toBeUndefined();
  });

  it('서버 이름으로 바꿔 보낸다', () => {
    const query = toStockQuery(FULL, 50);

    expect(query).toMatchObject({
      warehouseId: WAREHOUSE,
      search: '펌제',
      searchBy2: 'barcode',
      queue: ['in_stock', 'below_safety_stock'],
      sort: 'unshipped_desc',
      page: 3,
      limit: 50,
    });
  });
});
