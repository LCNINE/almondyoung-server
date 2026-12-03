export abstract class ApplicationException extends Error {
  abstract getErrorCode(): string;
  abstract getHttpStatus(): number;

  // 화면이 문구 말고도 알아야 할 것. 응답의 details 로 그대로 나가므로 개인정보를 싣지 않는다
  constructor(
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}
