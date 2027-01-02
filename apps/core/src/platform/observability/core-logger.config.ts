import type { Params } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { loggerConfig } from '@app/shared/observability/logger.config';

type LoggedRequest = { id?: unknown; method?: unknown; url?: unknown };

/** Core 검색어가 query string에 들어와도 요청 로그에는 경로만 남긴다. */
export function coreRequestLog(value: unknown) {
  const request = (value ?? {}) as LoggedRequest;
  const url = typeof request.url === 'string' ? request.url.split('?')[0] : undefined;

  return { id: request.id, method: request.method, url };
}

const base = loggerConfig.pinoHttp as Options;

export const coreLoggerConfig: Params = {
  ...loggerConfig,
  pinoHttp: {
    ...base,
    serializers: { ...base.serializers, req: coreRequestLog },
  },
};
