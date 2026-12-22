import { parseServerError } from '../../api/server-error';

export const SKU_GROUP_MEMBER_MOVED_MESSAGE = '이미 다른 상품으로 옮겨졌어요';

export function isSkuGroupMemberMoved(error: unknown): boolean {
  const { status, code } = parseServerError(error);

  return status === 409 && code === 'SKU_GROUP_MEMBER_MOVED';
}

export function removeSkuFromGroupErrorText(
  error: unknown,
  fallback: string
): string {
  if (isSkuGroupMemberMoved(error)) {
    return SKU_GROUP_MEMBER_MOVED_MESSAGE;
  }

  return parseServerError(error, fallback).message;
}
