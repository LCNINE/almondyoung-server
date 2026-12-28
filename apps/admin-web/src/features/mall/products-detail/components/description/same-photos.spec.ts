import {
  CELLS_PER_SIDE,
  MAX_CELL_DIFFERENCE,
  MAX_COLOR_DIFFERENCE,
  type PhotoPrint,
  findSamePhotos,
  toCells,
} from './same-photos';

type Color = [number, number, number];
type Paint = (x: number, y: number) => Color;

const WHITE: Color = [255, 255, 255];
const SIDE = 512;

const inside = (
  x: number,
  y: number,
  [left, top, right, bottom]: [number, number, number, number]
) => x >= left && x < right && y >= top && y < bottom;

const bottle: Paint = (x, y) => {
  if (inside(x, y, [0.35, 0.2, 0.65, 0.9])) {
    return y < 0.4 ? [40, 40, 45] : [225, 90, 120];
  }

  return WHITE;
};

const comb: Paint = (x, y) =>
  inside(x, y, [0.1, 0.45, 0.9, 0.6]) ? [225, 90, 120] : WHITE;

const recolored =
  (paint: Paint, change: number): Paint =>
  (x, y) => {
    const [red, green, blue] = paint(x, y);

    return red === 225 ? [red, green, blue + change] : [red, green, blue];
  };

const withText =
  (paint: Paint, strokes: number[]): Paint =>
  (x, y) =>
    strokes.some((left) => inside(x, y, [left, 0.92, left + 0.006, 0.96]))
      ? [30, 30, 30]
      : paint(x, y);

function draw(paint: Paint, size: number, noise = 0): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(size * size * 4);
  let seed = 7;

  for (let index = 0; index < size * size; index += 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const shake = noise * ((seed / 2147483648) * 2 - 1);
    const color = paint(
      ((index % size) + 0.5) / size,
      (Math.floor(index / size) + 0.5) / size
    );

    color.forEach((value, channel) => {
      pixels[index * 4 + channel] = value + shake;
    });
    pixels[index * 4 + 3] = 255;
  }

  return pixels;
}

function resize(pixels: Uint8ClampedArray, from: number): Uint8ClampedArray {
  const resized = new Uint8ClampedArray(SIDE * SIDE * 4);
  const at = (x: number, y: number, channel: number) =>
    pixels[
      (Math.min(from - 1, Math.max(0, y)) * from +
        Math.min(from - 1, Math.max(0, x))) *
        4 +
        channel
    ];

  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      const sourceX = ((x + 0.5) * from) / SIDE - 0.5;
      const sourceY = ((y + 0.5) * from) / SIDE - 0.5;
      const left = Math.floor(sourceX);
      const top = Math.floor(sourceY);
      const right = sourceX - left;
      const down = sourceY - top;

      for (let channel = 0; channel < 4; channel += 1) {
        resized[(y * SIDE + x) * 4 + channel] =
          (at(left, top, channel) * (1 - right) +
            at(left + 1, top, channel) * right) *
            (1 - down) +
          (at(left, top + 1, channel) * (1 - right) +
            at(left + 1, top + 1, channel) * right) *
            down;
      }
    }
  }

  return resized;
}

let made = 0;

function print(
  paint: Paint,
  over: Partial<PhotoPrint> = {},
  { size = SIDE, noise = 0 } = {}
): PhotoPrint {
  const pixels = draw(paint, size, noise);
  made += 1;

  return {
    size: made,
    hash: null,
    width: 1000,
    height: 1000,
    cells: toCells(size === SIDE ? pixels : resize(pixels, size), SIDE),
    ...over,
  };
}

const plain = (color: Color): PhotoPrint => print(() => color);

const flat = (value: number): PhotoPrint => ({
  ...print(bottle),
  cells: Array.from({ length: CELLS_PER_SIDE ** 2 * 3 }, () => value),
});

const found = (...prints: PhotoPrint[]) => [...findSamePhotos(prints)];

it('칸마다 색을 평균 낸다', () => {
  const cells = toCells(
    draw((x) => (x < 0.5 ? [200, 100, 0] : [0, 100, 200]), SIDE),
    SIDE
  );

  expect(cells).toHaveLength(CELLS_PER_SIDE ** 2 * 3);
  expect(cells.slice(0, 3)).toEqual([200, 100, 0]);
  expect(cells.slice(-3)).toEqual([0, 100, 200]);
});

it('투명한 곳은 흰 바탕으로 본다', () => {
  expect(
    new Set(toCells(new Uint8ClampedArray(SIDE * SIDE * 4), SIDE))
  ).toEqual(new Set([255]));
});

it('크기와 해시가 같으면 풀 수 없는 사진도 같은 파일로 본다', () => {
  const file = { size: 10, hash: 'a', cells: null };

  expect(found(print(bottle, file), print(comb, file))).toEqual([[1, 0]]);
  expect(
    found(print(bottle, file), print(bottle, { ...file, hash: 'b' }))
  ).toEqual([]);
  expect(
    found(print(bottle, file), print(bottle, { ...file, size: 11 }))
  ).toEqual([]);
  expect(
    found(
      print(bottle, { ...file, hash: null }),
      print(bottle, { ...file, hash: null })
    )
  ).toEqual([]);
});

it('크기를 줄인 같은 사진을 찾는다', () => {
  const small = { width: 500, height: 499 };

  expect(
    found(
      print(bottle, {}, { size: 1000 }),
      print(bottle, small, { size: 500 })
    )
  ).toEqual([[1, 0]]);
});

it('다시 저장해 거칠어진 같은 사진을 찾는다', () => {
  expect(found(print(bottle), print(bottle, {}, { noise: 12 }))).toEqual([
    [1, 0],
  ]);
});

it.each([6, 12, 40, -60])(
  '색만 다른 옵션 사진은 다른 사진이다: %p',
  (change) => {
    expect(found(print(bottle), print(recolored(bottle, change)))).toEqual([]);
  }
);

it('작은 글자만 달라도 다른 사진이다', () => {
  expect(
    found(
      print(withText(bottle, [0.1, 0.12, 0.14])),
      print(withText(bottle, [0.1, 0.12]))
    )
  ).toEqual([]);
});

it('흰 바탕이 대부분이어도 다른 상품은 다른 사진이다', () => {
  expect(found(print(bottle), print(comb))).toEqual([]);
});

it('가로세로 비율이 다르면 다른 사진이다', () => {
  expect(found(print(bottle), print(bottle, { height: 1100 }))).toEqual([]);
});

it('풀 수 없는 사진은 비교하지 않는다', () => {
  expect(found(print(bottle), print(bottle, { cells: null }))).toEqual([]);
});

it('차이가 기준까지면 같고, 기준을 넘으면 다르다', () => {
  expect(found(flat(100), flat(100 + MAX_CELL_DIFFERENCE))).toEqual([[1, 0]]);
  expect(found(flat(100), flat(101 + MAX_CELL_DIFFERENCE))).toEqual([]);
});

it('밝기가 비슷해도 색이 한쪽으로 다르면 다른 사진이다', () => {
  const step = MAX_COLOR_DIFFERENCE;

  expect(found(plain([128, 120, 120]), plain([120, 128, 128]))).toEqual([]);
  expect(found(plain([120, 120, 120]), plain([120 + step, 120, 120]))).toEqual([
    [1, 0],
  ]);
  expect(found(plain([120, 120, 120]), plain([121 + step, 120, 120]))).toEqual(
    []
  );
});

it('조금씩 다른 사진을 이어서 한 묶음으로 만들지 않는다', () => {
  expect(found(flat(100), flat(108), flat(116))).toEqual([[1, 0]]);
  expect(found(flat(108), flat(100), flat(116))).toEqual([
    [1, 0],
    [2, 0],
  ]);
});

it('묶음의 첫 사진이 아닌 앞 사진과 파일이 같아도 같은 묶음에 넣는다', () => {
  const file = { size: 10, hash: 'a' };

  expect(
    found(flat(100), { ...flat(108), ...file }, { ...flat(200), ...file })
  ).toEqual([
    [1, 0],
    [2, 0],
  ]);
});

it('열 장 떨어진 같은 사진도 찾는다', () => {
  const others = Array.from({ length: 9 }, (_, index) =>
    print(recolored(comb, -12 * (index + 1)))
  );

  expect(found(print(bottle), ...others, print(bottle))).toEqual([[10, 0]]);
});
