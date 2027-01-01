import {
  fillInOrder,
  matchPhoto,
  movePhoto,
  placePhotos,
  type PhotoItem,
} from './match-photo';

function valuesOf(...names: string[]) {
  return names.map((name) => ({ id: name, name }));
}

function photo(id: string, valueId: string | null = null): PhotoItem {
  return { id, file: new File(['x'], `${id}.jpg`), valueId };
}

function places(items: PhotoItem[]) {
  return items.map((item) => [item.id, item.valueId]);
}

const PRODUCT = '젤 컬러 10ml';

describe('matchPhoto', () => {
  const colors = valuesOf('001 누드핑크', '002 밀크화이트', '010 라벤더');

  it.each([
    ['001.jpg', '001 누드핑크'],
    ['1.PNG', '001 누드핑크'],
    ['젤컬러10ml_1.jpg', '001 누드핑크'],
    ['젤 컬러 10ml (2).jpg', '002 밀크화이트'],
    ['누드핑크.jpg', '001 누드핑크'],
    ['001_누드핑크.jpg', '001 누드핑크'],
    ['누드핑크_2.jpg', '001 누드핑크'],
    ['젤컬러10ml 밀크화이트 정면.webp', '002 밀크화이트'],
    ['002 정면.jpg', '002 밀크화이트'],
    ['IMG_8819.jpg', null],
    ['IMG_0001.jpg', null],
    ['젤컬러10ml.jpg', null],
    ['10ml.jpg', null],
    ['11.jpg', null],
    ['001 밀크화이트.jpg', null],
  ])('%s', (fileName, expected) => {
    expect(matchPhoto(fileName, colors, PRODUCT)).toBe(expected);
  });

  it.each([
    ['1.jpg', '1 레드'],
    ['001.jpg', '1 레드'],
    ['10.jpg', '10 블루'],
    ['11.jpg', '11 그린'],
    ['젤 컬러 10ml_1.jpg', '1 레드'],
  ])('%s 는 번호 전체가 같은 옵션에만 맞는다', (fileName, expected) => {
    expect(
      matchPhoto(fileName, valuesOf('10 블루', '11 그린', '1 레드'), PRODUCT)
    ).toBe(expected);
  });

  it('1번이 없으면 10번이나 11번에 넣지 않는다', () => {
    const values = valuesOf('10 블루', '11 그린');

    expect(matchPhoto('1.jpg', values, PRODUCT)).toBeNull();
    expect(matchPhoto('젤컬러10ml_1.jpg', values, PRODUCT)).toBeNull();
  });

  it('같은 이름이나 번호가 둘이면 고르지 않는다', () => {
    const values = valuesOf('001 누드핑크', '013 누드핑크', '1 레드');

    expect(matchPhoto('누드핑크.jpg', values, PRODUCT)).toBeNull();
    expect(matchPhoto('1.jpg', values, PRODUCT)).toBeNull();
    expect(matchPhoto('13_누드핑크.jpg', values, PRODUCT)).toBe('013 누드핑크');
  });

  it('맥에서 온 풀어 쓴 한글도 맞는다', () => {
    const fileName = '젤컬러10ml_누드핑크.jpg'.normalize('NFD');

    expect(matchPhoto(fileName, colors, PRODUCT)).toBe('001 누드핑크');
    expect(
      matchPhoto(
        '누드핑크.jpg',
        [{ id: 'nfd', name: '누드핑크'.normalize('NFD') }],
        PRODUCT.normalize('NFD')
      )
    ).toBe('nfd');
  });

  it('더 긴 옵션 이름이 먼저고, 서로 다른 이름이 둘이면 고르지 않는다', () => {
    const values = valuesOf('핑크', '누드핑크', '블랙');

    expect(matchPhoto('누드핑크_정면.jpg', values, PRODUCT)).toBe('누드핑크');
    expect(matchPhoto('핑크_정면.jpg', values, PRODUCT)).toBe('핑크');
    expect(matchPhoto('핑크 블랙.jpg', values, PRODUCT)).toBeNull();
  });

  it.each([
    ['누드핑크.jpg', ['누드핑크', '001 누드핑크'], null],
    ['001 누드핑크.jpg', ['누드핑크', '001 누드핑크'], '001 누드핑크'],
    ['핑크_누드핑크.jpg', ['핑크', '누드핑크'], null],
    ['누드핑크_핑크.jpg', ['핑크', '누드핑크'], null],
    ['누드핑크.jpg', ['핑크', '누드핑크'], '누드핑크'],
    ['누드핑크.jpg', ['누드', '핑크'], null],
    ['초코코코.jpg', ['초코코', '코코'], null],
    ['초코코.jpg', ['초코코', '코코'], '초코코'],
    ['젤 리무버.jpg', ['젤 리무버', '블랙'], '젤 리무버'],
    ['1.jpg', ['1', '1 레드'], null],
    ['1.5.jpg', ['1.5', '5'], '1.5'],
  ])('%s, 옵션 %j', (fileName, names, expected) => {
    expect(matchPhoto(fileName, valuesOf(...names), '젤')).toBe(expected);
  });

  it('짧은 영문과 숫자는 다른 말의 일부와 맞지 않는다', () => {
    const sizes = valuesOf('M', 'XL', '2XL', '5mm', '1.5mm');

    expect(matchPhoto('젤컬러10ml_M.jpg', sizes, PRODUCT)).toBe('M');
    expect(matchPhoto('젤컬러10ml.jpg', sizes, PRODUCT)).toBeNull();
    expect(matchPhoto('2XL_정면.jpg', sizes, PRODUCT)).toBe('2XL');
    expect(matchPhoto('XL_정면.jpg', sizes, PRODUCT)).toBe('XL');
    expect(matchPhoto('1.5mm_정면.jpg', sizes, PRODUCT)).toBe('1.5mm');
    expect(matchPhoto('1.jpg', sizes, PRODUCT)).toBeNull();
  });

  it('상품명이 비어도 번호와 이름으로 맞춘다', () => {
    expect(matchPhoto('002.jpg', colors, ' ')).toBe('002 밀크화이트');
    expect(matchPhoto('젤_1.jpg', colors, ' ')).toBeNull();
  });
});

describe('placePhotos', () => {
  it('두 파일이 같은 옵션에 맞으면 두 번째는 안 넣은 사진에 남긴다', () => {
    const items = [photo('001'), photo('누드핑크'), photo('IMG_1')];

    expect(places(placePhotos(items, valuesOf('001 누드핑크'), ''))).toEqual([
      ['001', '001 누드핑크'],
      ['누드핑크', null],
      ['IMG_1', null],
    ]);
  });
});

describe('movePhoto', () => {
  it('사진이 있는 옵션에 놓으면 두 사진이 자리를 바꾼다', () => {
    const items = [photo('a', 'v1'), photo('b', 'v2'), photo('c')];

    expect(places(movePhoto(items, 'a', 'v2'))).toEqual([
      ['a', 'v2'],
      ['b', 'v1'],
      ['c', null],
    ]);
  });

  it('안 넣은 사진을 놓으면 원래 사진이 안 넣은 사진으로 간다', () => {
    const items = [photo('a', 'v1'), photo('c')];

    expect(places(movePhoto(items, 'c', 'v1'))).toEqual([
      ['a', null],
      ['c', 'v1'],
    ]);
  });

  it('안 넣은 사진으로 빼면 다른 사진은 그대로다', () => {
    const items = [photo('a', 'v1'), photo('c')];

    expect(places(movePhoto(items, 'a', null))).toEqual([
      ['a', null],
      ['c', null],
    ]);
  });

  it('제자리이거나 없는 사진이면 그대로다', () => {
    const items = [photo('a', 'v1')];

    expect(movePhoto(items, 'a', 'v1')).toBe(items);
    expect(movePhoto(items, 'z', 'v1')).toBe(items);
  });
});

describe('fillInOrder', () => {
  it('고른 순서대로 빈 옵션에만 넣고 남는 사진은 그대로 둔다', () => {
    const items = [photo('a'), photo('b', 'v1'), photo('c'), photo('d')];

    expect(places(fillInOrder(items, ['v1', 'v2', 'v3']))).toEqual([
      ['a', 'v2'],
      ['b', 'v1'],
      ['c', 'v3'],
      ['d', null],
    ]);
  });
});
