import { CustomError } from '@/lib/api/customError';
import {
  REJECTED_MESSAGE,
  UNKNOWN_RESULT_MESSAGE,
} from '@/lib/api/transport-message';
import { deleteReason, isGone } from './delete-reason';
import { StockError } from './stock-write';

const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });
const UNKNOWN =
  '응답을 받지 못해 지워졌는지 알 수 없어요. 목록을 새로 불러와 확인해 주세요';

it.each([
  [
    'Cannot delete SKU s: Has active stock of 3 units. Please adjust stock to zero before deletion.',
    '재고가 남아 있어요',
  ],
  [
    'Cannot delete SKU s: Used in 1 product matching(s): m. Please remove from product matchings first.',
    '쇼핑몰 상품에 연결돼 있어요',
  ],
  [
    'Cannot delete SKU s: Has 1 active reservation(s). Please release all reservations first.',
    '주문 예약이 있어요',
  ],
  [
    'Failed to delete SKU s. It may have been deleted by another process.',
    '서버가 거절해 지우지 못했어요. 목록을 새로 불러와 확인해 주세요',
  ],
])('서버의 거절 %s 를 우리말로 바꾼다', (message, expected) => {
  expect(deleteReason(refused(409, 'CONFLICT', message))).toBe(expected);
});

it('옵션이 남은 상품은 지우지 않았다고 알린다', () => {
  expect(
    deleteReason(refused(409, 'SKU_GROUP_NOT_EMPTY', '옵션이 남아 있어요'))
  ).toBe('옵션이 남아 있어 상품을 지우지 않았어요');
});

it.each([
  new Error('Network Error'),
  new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 }),
  new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 504 }),
  refused(500, 'INTERNAL_SERVER_ERROR', '서버 오류가 발생했습니다'),
  refused(408, 'REQUEST_TIMEOUT', 'Request Timeout'),
])('결과를 모르면 지워졌는지 알 수 없다고 한다: %s', (err) => {
  expect(deleteReason(err)).toBe(UNKNOWN);
});

it('우리말 이유는 그대로 보이고 영어만 온 거절은 바꾼다', () => {
  expect(deleteReason(new StockError('권한이 바뀌었어요'))).toBe(
    '권한이 바뀌었어요'
  );
  expect(
    deleteReason(
      new CustomError({
        message: '이 작업에는 재고 관리 권한이 필요합니다.',
        statusCode: 403,
        response: { code: 'FORBIDDEN', message: 'Forbidden' },
      })
    )
  ).toBe('이 작업에는 재고 관리 권한이 필요합니다.');
  expect(deleteReason(refused(403, 'FORBIDDEN', 'Forbidden'))).toBe(
    '지울 권한이 없어요'
  );
  expect(
    deleteReason(
      new CustomError({
        message: REJECTED_MESSAGE,
        statusCode: 403,
        response: '',
      })
    )
  ).toBe('지울 권한이 없어요');
});

it('서버가 없다고 답한 것만 이미 지워진 것으로 본다', () => {
  expect(isGone(refused(404, 'NOT_FOUND', 'SKU with ID s not found'))).toBe(
    true
  );
  expect(isGone(refused(404, 'Not Found', 'Cannot DELETE /x'))).toBe(false);
  expect(
    isGone(new CustomError({ message: '요청 실패', statusCode: 404 }))
  ).toBe(false);
});
