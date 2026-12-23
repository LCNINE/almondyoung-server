import Anthropic from '@anthropic-ai/sdk';

type SentContent = { type: string; text?: string };

export type SentRequest = { system: string; messages: { content: SentContent[] }[] };

export function fakeAnthropic(answer: string, stopReason = 'end_turn') {
  const sent: SentRequest[] = [];
  const client = new Anthropic({
    apiKey: 'test',
    maxRetries: 0,
    fetch: (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));

      return Promise.resolve(
        Response.json({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [{ type: 'text', text: answer }],
          stop_reason: stopReason,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    },
  });

  return { client, sent };
}

export const fileIdOf = (n: number) => `018f70fb-8a0f-7d44-9f1b-4d6f563a${String(n).padStart(4, '0')}`;
