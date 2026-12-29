import { AssistantRunnerService, type RunEvent } from '../assistant-runner.service';
import type { UploadedFileRepository } from '../../../files/uploaded-file.repository';
import type { RequestTenantId } from '../../../tenancy/request-tenant';
import type { Message } from '../../lib/conversation';
import { runTool } from '../../../skills/registry';

const create = jest.fn();

jest.mock('../../lib/openai', () => ({
  ...jest.requireActual<object>('../../lib/openai'),
  getOpenAiClient: () => ({ responses: { create } }),
  logUsage: jest.fn(),
}));
jest.mock('../../../skills/registry', () => ({
  buildSystemPrompt: () => '지시문',
  buildToolDefinitions: () => [
    { name: 'find', description: '찾기', input_schema: { type: 'object', properties: { q: {}, page: {} } } },
  ],
  runTool: jest.fn(),
}));

type Request = { input: unknown[]; tools: unknown[]; store: boolean };

const requests: Request[] = [];

function respondWith(...rounds: unknown[][]) {
  for (const events of rounds) {
    create.mockImplementationOnce((body: Request) => {
      // 입력 배열은 라운드마다 자라므로 부른 시점의 모양을 떠 둔다.
      requests.push(structuredClone(body));
      return Promise.resolve(
        (async function* () {
          await Promise.resolve();
          yield* events;
        })(),
      );
    });
  }
}

const done = (item: unknown) => ({ type: 'response.output_item.done', item });
const completed = { type: 'response.completed', response: { status: 'completed', model: 'm' } };
const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' };
const call = (args: string) => ({
  type: 'function_call',
  id: 'fc_1',
  call_id: 'call_1',
  name: 'find',
  arguments: args,
});

async function run(history: Message[] = [{ role: 'user', content: '찾아줘' }]) {
  const runner = new AssistantRunnerService({} as UploadedFileRepository);
  const events: RunEvent[] = [];
  for await (const event of runner.run({
    history,
    grantedPermissions: [],
    attachments: [],
    coreHeaders: {} as never,
    signal: new AbortController().signal,
    tenant: 1 as unknown as RequestTenantId,
  })) {
    events.push(event);
  }

  const last = events[events.length - 1];
  if (last.type !== 'settled') throw new Error('settled 로 끝나지 않았다');
  return { events, last };
}

describe('AssistantRunnerService', () => {
  beforeEach(() => {
    create.mockReset();
    requests.length = 0;
    jest.mocked(runTool).mockReset().mockResolvedValue({ ok: true });
  });

  it('도구 결과를 추론 항목·호출과 함께 돌려주고 저장 형식은 그대로 둔다', async () => {
    respondWith(
      [done(reasoning), done(call('{"q":"글루"}')), completed],
      [{ type: 'response.output_text.delta', delta: '찾았습니다' }, completed],
    );

    const { last } = await run();

    expect(runTool).toHaveBeenCalledWith('find', { q: '글루' }, expect.anything(), []);
    expect(requests[0].store).toBe(false);
    expect(requests[0].tools).toEqual([expect.objectContaining({ type: 'function', name: 'find', strict: false })]);
    expect(requests[0].input[0]).toEqual({ role: 'developer', content: '지시문' });
    expect(requests[1].input.slice(requests[0].input.length)).toEqual([
      reasoning,
      call('{"q":"글루"}'),
      { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
    ]);
    expect(last).toMatchObject({ event: 'done', payload: { message: '찾았습니다' } });
    expect(last.payload.turnBlocks).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'find', arguments: '{"q":"글루"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
      { role: 'assistant', content: '찾았습니다' },
    ]);
  });

  it('예전 형식으로 저장된 대화를 이어 간다', async () => {
    respondWith([completed]);

    await run([
      { role: 'user', content: '올려줘' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'old', type: 'function', function: { name: 'find', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'old', content: '{"id":7}' },
      { role: 'assistant', content: '올렸습니다' },
    ]);

    expect(requests[0].input.slice(1, 5)).toEqual([
      { role: 'user', content: '올려줘' },
      { type: 'function_call', call_id: 'old', name: 'find', arguments: '{}' },
      { type: 'function_call_output', call_id: 'old', output: '{"id":7}' },
      { role: 'assistant', content: '올렸습니다' },
    ]);
  });

  it('도중에 끊긴 응답의 도구는 실행하지 않는다', async () => {
    respondWith([done(call('{"q":')), { type: 'response.incomplete', response: { status: 'incomplete', model: 'm' } }]);

    const { last } = await run();

    expect(runTool).not.toHaveBeenCalled();
    expect(last.event).toBe('done');
    expect(last.payload.message).toContain('중간에 끊겼습니다');
  });

  it.each([
    ['실패 이벤트', [{ type: 'response.failed', response: { error: { message: 'x' } } }]],
    ['완료 없이 끊긴 연결', [done(call('{}'))]],
  ])('%s 는 오류로 끝내고 도구를 실행하지 않는다', async (_name, events) => {
    respondWith(events);

    const { last } = await run();

    expect(last.event).toBe('error');
    expect(runTool).not.toHaveBeenCalled();
  });

  it('모델이 종료됐으면 다시 시도하라고 하지 않는다', async () => {
    create.mockRejectedValueOnce(Object.assign(new Error('deprecated'), { status: 404 }));

    const { last } = await run();

    expect(last.payload.message).toBe('AI 모델을 사용할 수 없습니다. 개발팀에 알려 주세요.');
  });
});
