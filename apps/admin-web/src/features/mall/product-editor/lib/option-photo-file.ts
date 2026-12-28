import { PRODUCT_IMAGE_CONTEXT_ID } from '@/lib/api/domains/files/upload.client';
import type { UploadFile } from '@/lib/api/domains/files/use-upload-file';
import {
  cropImageToArea,
  loadImage,
  type CropArea,
} from '@/lib/utils/image-crop';
import { OPTION_PHOTO_CROP } from '../../products-detail/components/options/option-photo-crop';

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const UNREADABLE = '열 수 없는 사진이에요.';
export const REJECTED = '서버가 받지 않는 사진이에요.';

const MAX_MEGABYTES = 50;

export function refuseFile(file: File): string | null {
  if (/\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/.test(file.type)) {
    return 'HEIC 사진은 넣을 수 없어요. JPG로 바꿔 주세요.';
  }

  if (!file.type.startsWith('image/')) {
    return '사진이 아니에요.';
  }

  if (!PHOTO_TYPES.includes(file.type)) {
    return 'JPG, PNG, WEBP 사진만 넣을 수 있어요.';
  }

  if (file.size > MAX_MEGABYTES * 1024 * 1024) {
    return `${MAX_MEGABYTES}MB보다 커서 넣을 수 없어요.`;
  }

  return null;
}

export function centerSquare(width: number, height: number): CropArea {
  const side = Math.min(width, height);

  return {
    x: Math.floor((width - side) / 2),
    y: Math.floor((height - side) / 2),
    width: side,
    height: side,
  };
}

export async function readCenterSquare(file: File): Promise<CropArea | null> {
  const url = URL.createObjectURL(file);

  try {
    const { naturalWidth, naturalHeight } = await loadImage(url);

    return naturalWidth > 0 && naturalHeight > 0
      ? centerSquare(naturalWidth, naturalHeight)
      : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadOptionPhoto(
  file: File,
  uploadFile: UploadFile
): Promise<string | null> {
  const area = await readCenterSquare(file);

  if (!area) {
    return null;
  }

  const cropped = await cropImageToArea(file, area, OPTION_PHOTO_CROP);
  const { id } = await uploadFile(cropped, {
    contextId: PRODUCT_IMAGE_CONTEXT_ID,
    isPublic: true,
  });

  return id;
}
