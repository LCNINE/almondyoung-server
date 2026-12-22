import { stockErrorText } from './stock-write';

export type BatchNote = { name: string; reason: string };

export type BatchResult = {
  done: number;
  failed: BatchNote[];
  skipped: BatchNote[];
};

export type Outcome = 'done' | { skip: string };

export async function runEach<T>(
  items: T[],
  nameOf: (item: T) => string,
  run: (item: T) => Promise<Outcome>
): Promise<BatchResult> {
  const result: BatchResult = { done: 0, failed: [], skipped: [] };

  for (const item of items) {
    try {
      const outcome = await run(item);

      if (outcome === 'done') {
        result.done += 1;
      } else {
        result.skipped.push({ name: nameOf(item), reason: outcome.skip });
      }
    } catch (err) {
      result.failed.push({ name: nameOf(item), reason: stockErrorText(err) });
    }
  }

  return result;
}

export const doneText = (result: BatchResult, unit = '개') =>
  `${result.done}${unit} 완료`;

export const noteText = ({ name, reason }: BatchNote) => `${name} · ${reason}`;
