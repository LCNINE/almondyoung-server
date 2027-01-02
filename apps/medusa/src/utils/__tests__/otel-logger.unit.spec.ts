import { logs } from '@medusajs/framework/opentelemetry/api';
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from '@opentelemetry/sdk-logs';

/**
 * 로거가 내보낸 로그가 SDK 의 로그 프로바이더에 «닿는가».
 *
 * 로그 API 는 전역 하나에 프로바이더를 등록하고 거기서 로거를 꺼내 쓰는 구조라, 로거와 SDK 가 서로 다른 API 패키지를 보면
 * 오류 없이 로그만 사라진다. OpenTelemetry SDK 3 에서 로그 API 가 `@opentelemetry/api` 로 옮겨지면서 실제로 그렇게 될 뻔했다(#1215).
 * 그래서 Medusa 가 쓰는 API(`@medusajs/framework/opentelemetry/api`)에 프로바이더를 등록하고 로거를 통과시킨다.
 */
describe('otel-logger', () => {
  const exporter = new InMemoryLogRecordExporter();

  beforeAll(() => {
    logs.setGlobalLoggerProvider(
      new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter })] }),
    );
  });
  afterAll(() => logs.disable());
  beforeEach(() => exporter.reset());

  it('info·error 가 프로바이더에 닿고 오류 속성이 실린다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS 파일이고, 프로바이더 등록 뒤에 불러와야 한다
    const { logger } = require('../otel-logger');

    logger.info('otel-logger spec info');
    logger.error('otel-logger spec error', new Error('boom'));

    const records = exporter.getFinishedLogRecords();
    expect(records.map((r) => r.body)).toEqual(['otel-logger spec info', 'otel-logger spec error']);
    expect(records[0].severityText).toBe('INFO');
    expect(records[1].attributes['exception.message']).toBe('boom');
  });
});
