export const CELLS_PER_SIDE = 64;
export const MAX_CELL_DIFFERENCE = 8;
export const MAX_COLOR_DIFFERENCE = 4;
const COLOR_BLOCK = 2;
const MAX_RATIO_DIFFERENCE = 0.02;

export type PhotoPrint = {
  size: number;
  hash: string | null;
  width: number;
  height: number;
  cells: number[] | null;
};

export function toCells(pixels: Uint8ClampedArray, side: number): number[] {
  const block = side / CELLS_PER_SIDE;
  const sums = Array.from({ length: CELLS_PER_SIDE ** 2 * 3 }, () => 0);

  for (let index = 0; index < side * side; index += 1) {
    const column = Math.floor((index % side) / block);
    const row = Math.floor(Math.floor(index / side) / block);
    const cell = (row * CELLS_PER_SIDE + column) * 3;
    const alpha = pixels[index * 4 + 3] / 255;

    for (let channel = 0; channel < 3; channel += 1) {
      sums[cell + channel] +=
        pixels[index * 4 + channel] * alpha + 255 * (1 - alpha);
    }
  }

  return sums.map((sum) => sum / block ** 2);
}

function isSameFile(left: PhotoPrint, right: PhotoPrint): boolean {
  return (
    left.hash !== null && left.hash === right.hash && left.size === right.size
  );
}

function hasOtherColor(changes: number[]): boolean {
  for (let row = 0; row < CELLS_PER_SIDE; row += COLOR_BLOCK) {
    for (let column = 0; column < CELLS_PER_SIDE; column += COLOR_BLOCK) {
      const sums = [0, 0, 0];

      for (let index = 0; index < COLOR_BLOCK ** 2; index += 1) {
        const y = row + Math.floor(index / COLOR_BLOCK);
        const x = column + (index % COLOR_BLOCK);

        for (let channel = 0; channel < 3; channel += 1) {
          sums[channel] += changes[(y * CELLS_PER_SIDE + x) * 3 + channel];
        }
      }

      const shift = (Math.max(...sums) - Math.min(...sums)) / COLOR_BLOCK ** 2;

      if (shift > MAX_COLOR_DIFFERENCE) {
        return true;
      }
    }
  }

  return false;
}

function isSamePicture(left: PhotoPrint, right: PhotoPrint): boolean {
  const { cells: leftCells } = left;
  const { cells } = right;

  if (!leftCells || !cells) {
    return false;
  }

  const ratio = (left.width * right.height) / (left.height * right.width);

  if (Math.abs(ratio - 1) > MAX_RATIO_DIFFERENCE) {
    return false;
  }

  const changes = leftCells.map((value, index) => value - cells[index]);

  return (
    changes.every((change) => Math.abs(change) <= MAX_CELL_DIFFERENCE) &&
    !hasOtherColor(changes)
  );
}

export function findSamePhotos(prints: PhotoPrint[]): Map<number, number> {
  const same = new Map<number, number>();
  const firsts: number[] = [];

  prints.forEach((print, index) => {
    const sameFile = prints
      .slice(0, index)
      .findIndex((other) => isSameFile(other, print));
    const first =
      sameFile === -1
        ? firsts.find((at) => isSamePicture(prints[at], print))
        : (same.get(sameFile) ?? sameFile);

    if (first === undefined) {
      firsts.push(index);
    } else {
      same.set(index, first);
    }
  });

  return same;
}
