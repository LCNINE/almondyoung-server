export const CELLS_PER_SIDE = 64;
export const MAX_CELL_DIFFERENCE = 8;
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

function isSamePicture(left: PhotoPrint, right: PhotoPrint): boolean {
  const { cells } = right;

  if (!left.cells || !cells) {
    return false;
  }

  const ratio = (left.width * right.height) / (left.height * right.width);

  return (
    Math.abs(ratio - 1) <= MAX_RATIO_DIFFERENCE &&
    left.cells.every(
      (value, index) => Math.abs(value - cells[index]) <= MAX_CELL_DIFFERENCE
    )
  );
}

export function findSamePhotos(prints: PhotoPrint[]): Map<number, number> {
  const same = new Map<number, number>();

  prints.forEach((print, index) => {
    const earlier = prints
      .slice(0, index)
      .findIndex(
        (other) => isSameFile(other, print) || isSamePicture(other, print)
      );

    if (earlier !== -1) {
      same.set(index, same.get(earlier) ?? earlier);
    }
  });

  return same;
}
