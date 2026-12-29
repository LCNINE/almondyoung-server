import type OpenAI from 'openai';
import type { Message } from './conversation';

type InputItem = OpenAI.Responses.ResponseInputItem;

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  return content.map((part: { text?: unknown }) => (typeof part.text === 'string' ? part.text : '')).join('');
}

/**
 * 저장된 대화를 Responses API 입력으로 옮긴다.
 *
 * DB 에는 Chat Completions 모양으로 쌓여 있다. 저장 형식을 바꾸면 지난 대화를 못 잇게 되므로
 * 저장은 그대로 두고 모델을 부르기 직전에만 옮긴다.
 */
export function toResponseInput(messages: Message[]): InputItem[] {
  return messages.flatMap((message): InputItem[] => {
    if (message.role === 'user') return [{ role: 'user', content: text(message.content) }];

    if (message.role === 'tool') {
      return [{ type: 'function_call_output', call_id: message.tool_call_id, output: text(message.content) }];
    }

    if (message.role !== 'assistant') return [];

    const items: InputItem[] = [];
    const content = text(message.content);
    if (content) items.push({ role: 'assistant', content });

    for (const call of message.tool_calls ?? []) {
      if (call.type !== 'function') continue;
      items.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      });
    }

    return items;
  });
}
