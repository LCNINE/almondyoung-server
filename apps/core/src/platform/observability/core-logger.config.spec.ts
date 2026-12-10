import type { Options } from 'pino-http';
import { coreLoggerConfig, coreRequestLog } from './core-logger.config';

describe('Core request logging', () => {
  it('retains a route path and drops the whole query and request body', () => {
    expect(
      coreRequestLog({
        id: 'request-one',
        method: 'GET',
        url: '/sales-orders?keyword=synthetic-secret&keywordType=phone',
        query: { keyword: 'synthetic-secret' },
        body: { keyword: 'synthetic-secret' },
        headers: { authorization: 'synthetic-secret' },
      }),
    ).toEqual({ id: 'request-one', method: 'GET', url: '/sales-orders' });
  });

  it('installs the sanitized request serializer for Core', () => {
    const options = coreLoggerConfig.pinoHttp as Options;
    expect(options.serializers?.req).toBe(coreRequestLog);
  });
});
