'use client';

import type { ComponentProps } from 'react';
import { CropDialog } from '@/components/common/image-gallery-field/crop-dialog';
import { PRODUCT_IMAGE_CONTEXT_ID } from '@/lib/api/domains/files/upload.client';
import { OPTION_PHOTO_CROP } from './option-photo-crop';

type Props = Pick<
  ComponentProps<typeof CropDialog>,
  'file' | 'fileId' | 'onClose' | 'onCropped' | 'onPickOther'
> & { name?: string };

export function OptionPhotoCropDialog({ name, ...props }: Props) {
  const guide =
    '쇼핑몰에는 정사각으로 보여요. 끌어서 위치를 맞추고 아래에서 확대할 수 있어요.';

  return (
    <CropDialog
      {...props}
      contextId={PRODUCT_IMAGE_CONTEXT_ID}
      aspect={1}
      cropOptions={OPTION_PHOTO_CROP}
      confirmLabel="이대로 넣기"
      description={name ? `${name} 사진이에요. ${guide}` : guide}
    />
  );
}
