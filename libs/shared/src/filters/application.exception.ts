export abstract class ApplicationException extends Error {
  abstract getErrorCode(): string;
  abstract getHttpStatus(): number;

  // 세부 정보는 필터가 허용 형상만 골라 응답한다.
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}
