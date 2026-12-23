import { type PhotoPrint, toCells } from './same-photos';

const CANVAS_SIDE = 512;

async function readHash(file: File): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      await file.arrayBuffer()
    );

    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

function readCells(bitmap: ImageBitmap): number[] | null {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIDE;
  canvas.height = CANVAS_SIDE;
  const context = canvas.getContext('2d', { willReadFrequently: true });

  if (!context) {
    return null;
  }

  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, CANVAS_SIDE, CANVAS_SIDE);

  return toCells(
    context.getImageData(0, 0, CANVAS_SIDE, CANVAS_SIDE).data,
    CANVAS_SIDE
  );
}

async function readPicture(
  file: File
): Promise<Pick<PhotoPrint, 'width' | 'height' | 'cells'>> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;

    try {
      return { width, height, cells: readCells(bitmap) };
    } finally {
      bitmap.close();
    }
  } catch {
    return { width: 0, height: 0, cells: null };
  }
}

export async function readPhotoPrints(
  files: File[],
  signal: AbortSignal
): Promise<PhotoPrint[]> {
  const prints: PhotoPrint[] = [];

  for (const file of files) {
    const { size } = file;
    const hasTwin = files.some(
      (other) => other !== file && other.size === size
    );
    const hash = hasTwin ? await readHash(file) : null;
    const picture = await readPicture(file);

    if (signal.aborted) {
      throw new Error('aborted');
    }

    prints.push({ size, hash, ...picture });
  }

  return prints;
}
