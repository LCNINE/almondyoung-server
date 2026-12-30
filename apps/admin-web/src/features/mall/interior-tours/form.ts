import type { InteriorTourAreaBand } from '@/lib/types/dto/products';

export const MAX_TOUR_PHOTOS = 30;
export const MAX_PHOTOS_MESSAGE = '사진은 30장까지 올릴 수 있습니다.';

// 스토어프론트 평수 필터와 같은 구간이다
export const AREA_BAND_OPTIONS: { value: InteriorTourAreaBand; label: string }[] = [
  { value: 'UP_TO_10', label: '10평 이하' },
  { value: '11_15', label: '11~15평' },
  { value: '16_20', label: '16~20평' },
  { value: '21_25', label: '21~25평' },
  { value: '26_30', label: '26~30평' },
  { value: 'OVER_30', label: '30평 초과' },
];

export function areaBandLabel(value: InteriorTourAreaBand | null): string {
  return AREA_BAND_OPTIONS.find((option) => option.value === value)?.label ?? '';
}

export function toAreaBand(value: string): InteriorTourAreaBand | null {
  return AREA_BAND_OPTIONS.find((option) => option.value === value)?.value ?? null;
}

export type TourFormErrors = {
  name?: string;
  categoryId?: string;
  photos?: string;
};

export function validateTourForm(form: {
  name: string;
  categoryId: string;
  photoFileIds: string[];
}): TourFormErrors {
  const errors: TourFormErrors = {};

  if (!form.name.trim()) {
    errors.name = '매장 이름을 입력하세요.';
  }

  if (!form.categoryId) {
    errors.categoryId = '업종을 고르세요.';
  }

  if (form.photoFileIds.length === 0) {
    errors.photos = '사진을 한 장 이상 올리세요.';
  } else if (form.photoFileIds.length > MAX_TOUR_PHOTOS) {
    errors.photos = MAX_PHOTOS_MESSAGE;
  }

  return errors;
}

const CONTACT_PHONE_PATTERN = /^0\d{1,2}-?\d{3,4}-?\d{4}$/;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function contactProblem(form: { name: string; phone: string; email: string }): string {
  if (!form.name.trim()) {
    return '연락처 이름을 입력하세요.';
  }

  if (!form.phone.trim()) {
    return '전화번호를 입력하세요.';
  }

  if (!CONTACT_PHONE_PATTERN.test(form.phone.trim())) {
    return '전화번호 형식을 확인하세요.';
  }

  if (form.email.trim() && !EMAIL_PATTERN.test(form.email.trim())) {
    return '이메일 형식을 확인하세요.';
  }

  return '';
}
