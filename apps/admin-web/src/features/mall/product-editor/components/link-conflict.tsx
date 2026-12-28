import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { HeldChoice } from '../lib/save-plan';
import type { ChangedOption } from '../model/editor-diff';
import { ChangedOptions } from './changed-options';

export function LinkConflict({
  option,
  onChoose,
}: {
  option: ChangedOption;
  onChoose: (choice: HeldChoice) => Promise<void>;
}) {
  const [choice, setChoice] = useState<HeldChoice | null>(null);
  const [waiting, setWaiting] = useState(false);

  async function send(chosen: HeldChoice) {
    setWaiting(true);
    await onChoose(chosen);
    setWaiting(false);
  }

  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p className="font-semibold">
        그 사이 다른 곳에서 바뀐 값이 있어서 저장하지 않았어요.
      </p>
      <p>고친 값은 화면에 남아 있어요. 쓸 값을 골라 주세요.</p>
      <div className="w-full bg-white">
        <ChangedOptions
          options={[option]}
          choices={new Map(choice ? [[option.key, choice]] : [])}
          disabled={waiting}
          onChoose={(_key, next) => setChoice(next)}
        />
      </div>
      <Button
        type="button"
        size="sm"
        disabled={!choice || waiting}
        onClick={() => choice && void send(choice)}
      >
        {waiting && <Spinner size="sm" />}
        {waiting ? '저장이 끝나기를 기다리고 있어요' : '고른 값으로 계속하기'}
      </Button>
    </div>
  );
}
