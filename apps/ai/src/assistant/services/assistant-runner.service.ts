import { Injectable, Logger } from '@nestjs/common';
import type { Permission } from '@app/authorization';
import { buildSystemPrompt, buildToolDefinitions, runTool } from '../../skills/registry';
import type { SkillAttachment, SkillContext } from '../../skills/types';
import { buildDateTimeContext } from '../lib/chat-datetime';
import { closeDanglingToolCalls, type Message } from '../lib/conversation';
import { getOpenAiClient, logUsage, model, toUserMessage } from '../lib/openai';
import { toResponseInput } from '../lib/response-input';
import type OpenAI from 'openai';
import { toResponseInputItems } from 'openai/lib/responses/ResponseInputItems';
import { urlEnv } from '../../platform/env';
import { UploadedFileRepository } from '../../files/uploaded-file.repository';
import type { RequestTenantId } from '../../tenancy/request-tenant';

/**
 * 한 요청 안에서 도는 도구 호출 라운드 상한. 모델이 같은 도구를 물고 늘어져도 여기서 끊긴다.
 * clip 의 MAX_TOOL_ROUNDS 와 같은 역할이다.
 */
const MAX_TURNS = 12;

/** 여기를 넘기면 다음 라운드로 넘어가지 않는다. 진행 중인 라운드는 끝까지 둔다. */
const TIME_BUDGET_MS = 40_000;

export type RunEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; status: 'running' | 'done' }
  | { type: 'settled'; event: 'done' | 'aborted' | 'error'; payload: RunResult };

export type RunResult = {
  message?: string;
  toolCalls: { name: string; input: unknown; result?: unknown }[];
  consumedIds: string[];
  /** 다음 턴에 그대로 되돌려줄 메시지. 이 턴에 새로 생긴 것만 담는다. */
  turnBlocks: Message[];
};

export type RunInput = {
  /** 이번 턴의 사용자 발화. 이미 DB 에 저장된 뒤 넘어온다. */
  history: Message[];
  /**
   * 이 요청이 라우트에서 판정받은 권한. 모델 앞에 놓일 도구를 여기서 가른다.
   */
  grantedPermissions: readonly Permission[];
  attachments: SkillAttachment[];
  coreHeaders: SkillContext['coreHeaders'];
  signal: AbortSignal;
  /** 올린 파일을 어느 대화에서 올렸는지 기록하려고 받는다. */
  sessionId?: string;
  /** 올린 파일의 테넌트(= 요청 테넌트, file-service 가 같은 토큰으로 적는 값). 수거 크론이 이 테넌트로 묻는다. */
  tenant: RequestTenantId;
  now?: Date;
};

/** 스킬의 provider 중립 정의를 OpenAI function 형식으로 옮긴다. */
function toOpenAiTools(grantedPermissions: readonly Permission[]): OpenAI.Responses.FunctionTool[] {
  return buildToolDefinitions(grantedPermissions).map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.input_schema as Record<string, unknown>,
    // 도구 스키마에 선택 인자가 있다. strict 로 두면 모든 인자가 필수가 된다.
    strict: false,
  }));
}

@Injectable()
export class AssistantRunnerService {
  private readonly logger = new Logger(AssistantRunnerService.name);

  constructor(private readonly uploadedFiles: UploadedFileRepository) {}

  /**
   * 권한 조합별 도구 정의. 조합은 몇 개뿐이고 프로세스 수명 동안 바뀌지 않으므로
   * 한 번 만들어 재사용한다 — 매 요청 다시 만들면 같은 JSON 을 반복해 직렬화할 뿐이다.
   */
  private readonly toolsByPermissions = new Map<string, OpenAI.Responses.FunctionTool[]>();

  private toolsFor(grantedPermissions: readonly Permission[]): OpenAI.Responses.FunctionTool[] {
    const key = [...grantedPermissions].sort().join('|');
    const cached = this.toolsByPermissions.get(key);
    if (cached) return cached;

    const tools = toOpenAiTools(grantedPermissions);
    this.toolsByPermissions.set(key, tools);
    return tools;
  }

  /**
   * 모델을 돌리며 이벤트를 흘린다. 컨트롤러는 이 제너레이터를 SSE 프레임으로 옮기기만 한다 —
   * HTTP 를 모르는 곳에 루프를 두면 테스트가 쉽고, 나중에 큐 워커에서도 같은 코드를 쓴다.
   */
  async *run(input: RunInput): AsyncGenerator<RunEvent> {
    const { history, attachments, coreHeaders, signal, grantedPermissions } = input;

    const ctx: SkillContext = {
      coreHeaders,
      // 포트는 scripts/local/e2e-env-map.sh 가 정본이다 — 3000 은 user-service 고
      // core 는 3100, file-service 는 3010 이다. 틀린 폴백은 도구를 IdP 로 보내고
      // 모델은 원인을 알 수 없는 404 만 받는다.
      coreApiUrl: urlEnv('CORE_API_URL', 'http://localhost:3100'),
      fileServiceUrl: urlEnv('FILE_SERVICE_URL', 'http://localhost:3010'),
      // 도구 안에서 조회 → 저장으로 이어질 때, 취소 이후 저장이 나가는 것을 막는다.
      signal,
      attachments,
      onUpload: (fileId, contextId) =>
        this.uploadedFiles.record(fileId, contextId, input.sessionId ?? null, input.tenant),
    };

    const messages: Message[] = history.filter((m) => m.role !== 'system');

    // 지금이 언제인지는 마지막 사용자 턴 뒤에 붙인다. 시스템 프롬프트에 두면 캐시되는
    // 접두사의 맨 앞이 매 요청 바뀌어 캐시가 통째로 깨진다 (clip chat.constants.ts 의 교훈).
    messages.push({ role: 'user', content: buildDateTimeContext(input.now ?? new Date()) });

    // 첨부가 있으면 모델이 그 사실을 알아야 업로드 도구를 부를 수 있다.
    // 파일 내용은 넘기지 않는다 — .xlsx 는 모델이 읽을 수 있는 형식이 아니고,
    // 도구가 바이트를 그대로 Core 로 넘기므로 읽을 필요도 없다.
    if (attachments.length > 0) {
      messages.push({
        role: 'user',
        content: `[이번 메시지에 첨부된 파일: ${attachments.map((a) => a.fileName).join(', ')}]`,
      });
    }

    /** 이 턴에 새로 생긴 메시지만 따로 모은다 — 저장할 것은 이것뿐이다. */
    const turnStart = messages.length;

    // 지시문은 매번 서버가 새로 붙인다 — 고치면 진행 중인 대화에도 바로 반영된다.
    // instructions 인자는 입력 뒤에 붙어 캐시되는 접두사가 되지 못하므로 첫 항목으로 넣는다.
    const modelInput: OpenAI.Responses.ResponseInputItem[] = [
      { role: 'developer', content: buildSystemPrompt(grantedPermissions) },
      ...toResponseInput(messages),
    ];

    const addToolResult = (callId: string, output: string) => {
      messages.push({ role: 'tool', tool_call_id: callId, content: output });
      modelInput.push({ type: 'function_call_output', call_id: callId, output });
    };

    /**
     * 업로드 도구가 실제로 쓴 첨부의 키만 모은다. 도구가 ok:true 를 줘도 일부만 올라갈 수
     * 있어서(파일명 불일치·개별 실패), 전부 소비한 것으로 치면 재시도할 파일까지 사라진다.
     */
    const consumedIds = new Set<string>();
    // 결과까지 클라이언트로 내려보낸다 — 패널이 상품 목록 같은 것을 카드로 렌더한다.
    const toolCalls: { name: string; input: unknown; result?: unknown }[] = [];

    const aborted = () => signal.aborted;
    const snapshot = (message?: string): RunResult => ({
      message,
      toolCalls,
      consumedIds: [...consumedIds],
      turnBlocks: closeDanglingToolCalls(messages.slice(turnStart)),
    });

    const startedAt = Date.now();

    try {
      for (let turn = 0; turn < MAX_TURNS; turn += 1) {
        if (aborted()) {
          yield { type: 'settled', event: 'aborted', payload: snapshot() };
          return;
        }
        if (turn > 0 && Date.now() - startedAt > TIME_BUDGET_MS) {
          yield {
            type: 'settled',
            event: 'done',
            payload: snapshot('시간이 오래 걸려 여기서 멈췄습니다. 이어서 진행하려면 "계속"이라고 말씀해 주세요.'),
          };
          return;
        }

        // 스트리밍으로 받아 텍스트를 곧바로 흘려보낸다. 도구를 여러 번 도는
        // 작업은 20초 넘게 걸려서, 침묵이 길면 고장으로 읽힌다.
        const streamed = await getOpenAiClient().responses.create(
          {
            model: model(),
            input: modelInput,
            tools: this.toolsFor(grantedPermissions),
            reasoning: { effort: 'medium' },
            // 대화 원본은 우리 DB 에 있다. OpenAI 쪽에 응답을 남기지 않는다.
            store: false,
            stream: true,
          },
          { signal },
        );

        let content = '';
        let response: OpenAI.Responses.Response | null = null;
        const output: OpenAI.Responses.ResponseOutputItem[] = [];

        for await (const event of streamed) {
          if (aborted()) {
            yield { type: 'settled', event: 'aborted', payload: snapshot() };
            return;
          }

          if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
            content += event.delta;
            yield { type: 'delta', text: event.delta };
          } else if (event.type === 'response.output_item.done') {
            output.push(event.item);
          } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
            response = event.response;
          } else if (event.type === 'response.failed') {
            throw new Error(event.response.error?.message ?? 'OpenAI 응답 실패');
          } else if (event.type === 'error') {
            throw new Error(event.message);
          }
        }

        if (aborted()) {
          yield { type: 'settled', event: 'aborted', payload: snapshot() };
          return;
        }
        if (!response) throw new Error('OpenAI 응답이 끝나기 전에 연결이 끊겼다');

        logUsage(response.usage, { turn }, response.model);

        // 도중에 끊긴 응답의 도구 호출은 인자가 잘렸을 수 있어 실행하지 않는다.
        if (response.status === 'incomplete') {
          if (content) messages.push({ role: 'assistant', content });
          const notice = '답변이 중간에 끊겼습니다. 이어서 진행하려면 "계속"이라고 말씀해 주세요.';
          yield { type: 'settled', event: 'done', payload: snapshot(content ? `${content}\n\n${notice}` : notice) };
          return;
        }

        // 추론 항목까지 그대로 돌려줘야 다음 라운드가 도구를 부른 이유를 이어받는다.
        modelInput.push(...toResponseInputItems(output));

        const calls = output
          .filter((item) => item.type === 'function_call')
          .map((item) => ({ id: item.call_id, name: item.name, args: item.arguments }));

        // content 를 null 로 둘 수 있는 것은 tool_calls 가 같이 있을 때뿐이다.
        // 도구를 부르지 않고 말도 없이 끝난 턴을 null 로 저장하면, 다음 턴에 그 기록을
        // 되돌려줄 때 OpenAI 가 대화 전체를 400 으로 거부한다
        // ("Invalid value for 'content': expected a string, got null").
        // ask_choice 로 선택지만 내고 말을 보태지 않는 턴이 정확히 이 모양이다.
        messages.push({
          role: 'assistant',
          content: calls.length > 0 ? content || null : content,
          ...(calls.length > 0
            ? {
                tool_calls: calls.map((c) => ({
                  id: c.id,
                  type: 'function' as const,
                  function: { name: c.name, arguments: c.args || '{}' },
                })),
              }
            : {}),
        });

        if (calls.length === 0) {
          yield { type: 'settled', event: 'done', payload: snapshot(content) };
          return;
        }

        for (const call of calls) {
          // 무엇을 하는 중인지 알린다. 도구가 여러 개면 침묵이 길어진다.
          yield { type: 'tool', name: call.name, status: 'running' };

          // 모델이 만든 JSON 이라 깨질 수 있다 — 파싱 실패를 도구 오류로 돌려주면
          // 모델이 스스로 고쳐 다시 부른다. 여기서 던지면 루프가 죽는다.
          let toolInput: unknown;
          try {
            toolInput = call.args ? JSON.parse(call.args) : {};
          } catch {
            addToolResult(
              call.id,
              JSON.stringify({ ok: false, error: '인자가 올바른 JSON 이 아니다. 다시 만들어 호출한다.' }),
            );
            continue;
          }

          // 도구 하나가 끝날 때마다 확인한다 — 취소 뒤에 발행 같은 되돌리기 어려운
          // 작업이 이어지는 것을 막는다.
          if (aborted()) {
            yield { type: 'settled', event: 'aborted', payload: snapshot() };
            return;
          }

          let result: unknown;
          try {
            result = await runTool(call.name, toolInput, ctx, grantedPermissions);
          } catch (toolError) {
            if (aborted() || (toolError as Error)?.name === 'AbortError') {
              yield { type: 'settled', event: 'aborted', payload: snapshot() };
              return;
            }
            throw toolError;
          }

          toolCalls.push({ name: call.name, input: toolInput, result });
          const consumed = (result as { consumedIds?: unknown })?.consumedIds;
          if (Array.isArray(consumed)) {
            for (const id of consumed) {
              if (typeof id === 'string') consumedIds.add(id);
            }
          }
          yield { type: 'tool', name: call.name, status: 'done' };

          addToolResult(call.id, JSON.stringify(result ?? null));
        }
      }

      // 한도로 끊겨도 그때까지 실행된 도구 결과(업로드한 fileId 등)는 살려 보낸다.
      yield {
        type: 'settled',
        event: 'done',
        payload: snapshot('작업이 너무 많은 단계로 길어져 중단했습니다. 요청을 나눠서 다시 말씀해 주세요.'),
      };
    } catch (err) {
      if (aborted() || (err as Error)?.name === 'AbortError') {
        yield { type: 'settled', event: 'aborted', payload: snapshot() };
        return;
      }
      this.logger.error(`어시스턴트 오류: ${(err as Error)?.message?.slice(0, 300)}`);
      yield { type: 'settled', event: 'error', payload: snapshot(toUserMessage(err)) };
    }
  }
}
