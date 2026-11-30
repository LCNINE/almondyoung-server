import { BadRequestError } from '@app/shared';

const MIN_LENGTH = 2;
const MAX_LENGTH = 30;

export function normalizeDeliveryMessagePhrase(raw: string): string {
  const phrase = raw.trim().replace(/\s+/g, ' ');
  const length = [...phrase].length;

  if (length < MIN_LENGTH || length > MAX_LENGTH) {
    throw new BadRequestError(`문구는 ${MIN_LENGTH}자 이상 ${MAX_LENGTH}자 이하여야 합니다.`);
  }

  // 원문과 맞춰 보는 문구라, 숫자를 받으면 가린 공동현관 비밀번호를 알아낼 수 있다
  if (/[\p{Nd}#*＃＊]/u.test(phrase)) {
    throw new BadRequestError('문구에는 숫자, #, * 를 넣을 수 없습니다.');
  }

  return phrase;
}
