export const MAX_TOUR_PHOTOS = 30;
export const MAX_PHOTOS_MESSAGE = '사진은 30장까지 올릴 수 있습니다.';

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
