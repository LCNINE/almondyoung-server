import { OrderEditPreviewStaleError, OrderEditRefusedError } from '../order-edit.errors';

/**
 * 적용 응답을 잃은 화면이 «새 키»로 같은 본문·같은 미리보기 토큰을 다시 보낸 결과 — 거절이면 그 코드, 두 번째로 적용되면 `applied`.
 * 같은 키의 재전송은 커맨드 멱등이 재생한다. 키를 잃은 재전송을 막는 것은 처리기의 지문·거절뿐이라 편집 종류마다 고정한다.
 */
export async function resendOutcome(resend: () => Promise<unknown>): Promise<string> {
  try {
    await resend();
    return 'applied';
  } catch (error) {
    if (error instanceof OrderEditPreviewStaleError || error instanceof OrderEditRefusedError) {
      return error.getErrorCode();
    }
    throw error;
  }
}
