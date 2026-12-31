export type SendCause = 'zero' | 'changed' | 'resend';

export type PlannedSend = { channelItemId: string; quantity: number; cause: SendCause };
