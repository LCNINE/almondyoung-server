import { Writable } from 'node:stream';
import * as pino from 'pino';
import { loggerConfig } from './logger.config';

function redactOption() {
  const options = loggerConfig.pinoHttp;
  if (!options || Array.isArray(options) || !('redact' in options) || !options.redact) {
    throw new Error('pinoHttp redact 설정이 없다');
  }
  return options.redact;
}

function logRequest(headers: Record<string, string>): string {
  let line = '';
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      line += chunk.toString();
      done();
    },
  });
  pino({ redact: redactOption() }, sink).warn({ req: { method: 'POST', url: '/x', headers } }, 'request');
  return line;
}

describe('요청 로그의 헤더 가림', () => {
  it('멱등 키 헤더를 지운다', () => {
    const line = logRequest({ 'idempotency-key': 'key-must-not-leak', 'content-type': 'application/json' });

    expect(line).not.toContain('key-must-not-leak');
    expect(line).not.toContain('idempotency-key');
    expect(line).toContain('application/json');
  });

  it('인증 헤더와 쿠키도 그대로 지운다', () => {
    const line = logRequest({ authorization: 'Bearer token-must-not-leak', cookie: 'sid=cookie-must-not-leak' });

    expect(line).not.toContain('token-must-not-leak');
    expect(line).not.toContain('cookie-must-not-leak');
  });
});
