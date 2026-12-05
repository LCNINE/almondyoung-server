import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { FileContext } from '../types/file.types';

/** 브라우저가 직접 열면 그 주소의 문서로 실행되는 형식. */
const ACTIVE_CONTENT_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'text/javascript',
  'application/javascript',
]);

/** `image/svg+xml; charset=utf-8` → `image/svg+xml`. 매개변수나 대소문자로 목록을 비켜 가지 못하게 한다. */
function baseMimeType(mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase();
}

@Injectable()
export class FileContextValidator {
  getPublicAccessPolicy(context: FileContext): {
    required: boolean;
    default?: boolean;
  } {
    const { allowPublic, allowPrivate } = context;

    if (!allowPublic && !allowPrivate) {
      throw new BadRequestError(`${context.name} does not allow any uploads`);
    }

    if (allowPublic && !allowPrivate) {
      return { required: false, default: true };
    }

    if (!allowPublic && allowPrivate) {
      return { required: false, default: false };
    }

    return { required: true };
  }

  resolveIsPublic(context: FileContext, requestedIsPublic?: boolean): boolean {
    const policy = this.getPublicAccessPolicy(context);

    if (policy.required && requestedIsPublic === undefined) {
      throw new BadRequestError(`${context.name} requires explicit isPublic value`);
    }

    const isPublic = requestedIsPublic ?? policy.default!;

    if (isPublic && !context.allowPublic) {
      throw new BadRequestError(`${context.name} does not allow public uploads`);
    }

    if (!isPublic && !context.allowPrivate) {
      throw new BadRequestError(`${context.name} does not allow private uploads`);
    }

    return isPublic;
  }

  /**
   * Check if actual MIME type matches the pattern
   * Supports:
   * - Exact match: "image/jpeg"
   * - Type wildcard: "image/*"
   * - Full wildcard: (matches all types)
   *
   * 브라우저가 문서로 열어 스크립트를 돌리는 형식(svg·html·xml)은 와일드카드로는 통과하지 못한다 —
   * 컨텍스트가 그 형식을 이름으로 적었을 때만 받는다. `image/*` 는 «사진» 을 뜻하고 쓴 것이다.
   */
  private matchesMimeType(actual: string, pattern: string): boolean {
    if (actual === pattern) {
      return true;
    }

    if (ACTIVE_CONTENT_MIME_TYPES.has(baseMimeType(actual))) {
      return false;
    }

    if (pattern === '*/*') {
      return true;
    }

    if (pattern.endsWith('/*')) {
      const [patternType] = pattern.split('/');
      const [actualType] = actual.split('/');
      return patternType === actualType;
    }

    return false;
  }

  /**
   * Validate MIME type against whitelist (throws exception)
   */
  validateMimeType(context: FileContext, mimeType: string): void {
    if (!context.allowedMimeTypes || context.allowedMimeTypes.length === 0) {
      return;
    }

    const isAllowed = context.allowedMimeTypes.some((pattern) => this.matchesMimeType(mimeType, pattern));

    if (!isAllowed) {
      throw new BadRequestError(
        `Invalid file type for ${context.name}. ` +
          `Allowed: ${context.allowedMimeTypes.join(', ')}. ` +
          `Got: ${mimeType}`,
      );
    }
  }

  /**
   * Check if MIME type is valid (returns boolean, no exception)
   */
  isValidMimeType(context: FileContext, mimeType: string): boolean {
    if (!context.allowedMimeTypes || context.allowedMimeTypes.length === 0) {
      return true;
    }

    return context.allowedMimeTypes.some((pattern) => this.matchesMimeType(mimeType, pattern));
  }

  validateFileSize(context: FileContext, size: number): void {
    if (size > context.maxFileSize) {
      throw new BadRequestError(
        `File size too large for ${context.name}. ` + `Max: ${(context.maxFileSize / 1024 / 1024).toFixed(1)}MB`,
      );
    }
  }
}
