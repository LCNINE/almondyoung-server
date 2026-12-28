import { type PhotoPrint, toCells } from './same-photos';

type Picture = Pick<PhotoPrint, 'width' | 'height' | 'cells'>;

const CANVAS_SIDE = 512;
const NO_PICTURE: Picture = { width: 0, height: 0, cells: null };

function stopIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw new Error('aborted');
  }
}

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

async function isMoving(file: File): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 21).arrayBuffer());
  const textAt = (start: number, end: number) =>
    String.fromCharCode(...bytes.slice(start, end));

  return (
    textAt(0, 4) === 'GIF8' ||
    (textAt(0, 4) === 'RIFF' &&
      textAt(8, 16) === 'WEBPVP8X' &&
      (bytes[20] & 2) !== 0)
  );
}

async function readPicture(file: File, signal: AbortSignal): Promise<Picture> {
  try {
    if (await isMoving(file)) {
      return NO_PICTURE;
    }

    stopIfAborted(signal);

    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;

    try {
      stopIfAborted(signal);

      return { width, height, cells: readCells(bitmap) };
    } finally {
      bitmap.close();
    }
  } catch {
    stopIfAborted(signal);

    return NO_PICTURE;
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
    stopIfAborted(signal);

    const picture = await readPicture(file, signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    stopIfAborted(signal);

    prints.push({ size, hash, ...picture });
  }

  return prints;
}
